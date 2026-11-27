// economy 领域主管线 → data/layers/economy.json （《文明》金币 Gold）
// 用法: node pipeline/economy.mjs        （只读 raw/economy 下的缓存；下载见 economy-fetch*.mjs / economy-chen.mjs）
//
// 数据层次（2024 与 2025 两套；hex 层以 2025 为准；全部为当年价，单位 亿元）：
//  省级  : 《湖北统计年鉴2025》附录「全国分省主要指标」（转载国家统计局分省数据）——GDP、三次产业、人均、一般公共预算收入
//          + 维基百科「中华人民共和国省级行政区地区生产总值列表」（2020–2025 分省 GDP，用于跨年折算）
//  地级  : 官方省统计年鉴 2025（广东/湖北/山东/云南）> 维基百科各省地级市 GDP 列表（2024/2023 表）
//          > 维基百科城市条目信息框/正文（注明年份） > 按省份名义增速折算到 2024 > 仍缺失的按 Chen 栅格份额分省内余额
//  县级  : 官方年鉴县级表（广东/湖北县域/云南）+ 直辖市区锚点；其余按 Chen 2022 栅格^a × 七普人口^b × 密度^c（官方县值校准）在地级市内估算
//  2025  : 省级 = 维基「2025年名义GDP」表（各省初步核算/统计公报）+ 聚汇数据汇编的各省三次产业/人均/财政；
//          地级 = 聚汇数据各省「地级市 GDP 排行榜 2025」（汇编各市统计公报）> 维基条目信息框/正文注明 2025 年 > 2024 值 × 本省名义增速；
//          县级 = 聚汇数据「各区县 GDP 排行榜 2025」> 县级 2024 在地级市内的份额 × 地级 2025（见第 5b/6b 步）
//  hex   : 县级 2025 GDP 在县内按人口（data/layers/population.json 的 hex.pop，若存在）摊分，否则按 Chen 栅格，再否则按面积
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT, loadGrid, loadCounties, writeLayer, roundArr } from '../lib/grid.mjs';
import { parseTables, num as wnum } from './economy-wikitables.mjs';
import { parseInfobox, extractBody } from './economy-parse.mjs';
import { readBook } from './economy-xls.mjs';
import { matchName, core } from './economy-names.mjs';
import { ghRows, ghUrl, GH_PROV, GH_MUNI, GH_HAINAN } from './economy-gotohui.mjs';

const RAW = path.join(ROOT, 'raw/economy');
const YB = path.join(RAW, 'yearbook');
const G = loadGrid(); const C = loadCounties();
const N = G.hexes.length;
const TODAY = '2026-11-26';
const log = (...a) => console.log(...a);
const warnings = [];
const warn = (s) => { warnings.push(s); console.warn('WARN', s); };

// ---------------- 基础索引 ----------------
const provName = {}; // provAd -> name
const citiesOfProv = {}; // provAd -> [{ad,name}]
for (const [ad, c] of Object.entries(C.cities)) {
  provName[c.prov] = c.provName;
  (citiesOfProv[c.prov] ||= []).push({ ad, name: c.name });
}
const provList = Object.entries(provName).map(([ad, name]) => ({ ad, name }));
const countiesOfCity = {}; const countiesOfProv = {};
for (const [ad, u] of Object.entries(C.byAdcode)) {
  (countiesOfCity[u.city] ||= []).push({ ad, name: u.name });
  (countiesOfProv[u.prov] ||= []).push({ ad, name: u.name, city: String(u.city) });
}
const NOSTATS = new Set(['710000', '810000', '820000']); // 台湾、香港、澳门：大陆统计不含
const isStatCity = (ad) => !NOSTATS.has(String(C.cities[ad].prov)) && C.cities[ad].kind !== 'province';

// ---------------- 1. 省级 ----------------
const prov = {}; // provAd -> {gdp:{year:v}, primary, secondary, tertiary, gdppc, fiscal:{year:v}}
const P = (ad) => (prov[ad] ||= { gdp: {}, fiscal: {} });
const HB = path.join(YB, 'hubei2025/x/湖北统计年鉴2025-定/湖北统计年鉴2025-定');
{
  const [t] = readBook(path.join(HB, '附录 全国分省主要指标/附录106-0-地区生产总值（2024）.xls'));
  for (const r of t.rows) {
    const ad = matchName(r.name, provList); if (!ad) continue;
    const p = P(ad); p.gdp[2024] = r.nums[2]; p.primary = r.nums[3]; p.secondary = r.nums[4]; p.tertiary = r.nums[5]; p.gdppc = r.nums[7];
  }
  const [f] = readBook(path.join(HB, '附录 全国分省主要指标/附录111-分地区一般公共预算收入.xls'));
  for (const r of f.rows) {
    const ad = matchName(r.name, provList); if (!ad) continue;
    for (let k = 0; k < 8; k++) if (r.nums[2 + k] != null) P(ad).fiscal[2017 + k] = r.nums[2 + k];
  }
}
// 维基：分省 2020–2024（百万元）+ 2025 初步
{
  const j = JSON.parse(fs.readFileSync(path.join(RAW, 'wiki/中华人民共和国省级行政区地区生产总值列表.json'), 'utf8'));
  const ts = parseTables(j.html);
  const t1 = ts.find((t) => /主要年份现价名义GDP（百万人民币）/.test(t.caption));
  const t0 = ts.find((t) => /2025年名义GDP/.test(t.caption));
  const yrs = t1.header.map((h) => { const m = h.match(/^(20\d\d)/); return m ? +m[1] : null; });
  for (const r of t1.rows) {
    const ad = matchName(r[0], provList); if (!ad) continue;
    yrs.forEach((y, k) => { if (y && y !== 2024 && wnum(r[k]) != null) P(ad).gdp[y] ??= wnum(r[k]) / 100; });
    // 2024(p) 列只作对照，官方 2024 以年鉴为准
  }
  for (const r of t0.rows) { const ad = matchName(r[0], provList); if (ad && wnum(r[1]) != null) P(ad).gdp2025p = wnum(r[1]) / 100; }
}
for (const ad of Object.keys(prov)) if (!prov[ad].gdp[2024]) warn('省份缺 2024 GDP ' + provName[ad]);
// 2025（省级）：GDP 主值 = 维基「2025年名义GDP」表（各省统计局 2026 年 1 月初步核算，与 2025 统计公报一致）；
// 三次产业、人均 GDP、一般公共预算收入 = 聚汇数据（gotohui）汇编的各省 2025 公报数（省级排行榜，缓存于 raw/economy/y2025/gotohui）
const GH_PROV_KEYS = { gdp: 'gdpGh', diyi: 'primary2025', dier: 'secondary2025', disan: 'tertiary2025', renjun: 'gdppc2025', yshouru: 'fiscal2025' };
const ghUsedPages = new Set();
for (const [k, f] of Object.entries(GH_PROV_KEYS)) {
  const p = `/ranking/${k}/province/2025`; const rows = ghRows(p);
  if (!rows) { warn('缺 2025 省级缓存 ' + p + '（先运行 node pipeline/economy-fetch-2025.mjs）'); continue; }
  ghUsedPages.add(p);
  for (const r of rows) { const ad = matchName(r.name, provList); if (ad && !NOSTATS.has(ad)) P(ad)[f] = r.value; }
}
for (const [ad, p] of Object.entries(prov)) {
  if (NOSTATS.has(ad)) continue;
  // 主值取聚汇（精确到 0.1 亿元，汇编各省公报）；维基分省表多取整到十亿元，只作核对
  p.gdp[2025] = p.gdpGh ?? p.gdp2025p;
  if (p.gdp2025p != null && p.gdpGh != null && Math.abs(p.gdpGh / p.gdp2025p - 1) > 0.002) warn(`${provName[ad]} 2025 GDP 维基 ${p.gdp2025p} 与聚汇 ${p.gdpGh} 不一致`);
  const s3 = (p.primary2025 ?? NaN) + (p.secondary2025 ?? NaN) + (p.tertiary2025 ?? NaN);
  if (!(Math.abs(s3 / p.gdp[2025] - 1) < 0.01)) { if (p.primary2025 != null) warn(`${provName[ad]} 2025 三次产业之和 ${s3.toFixed(0)} ≠ GDP ${p.gdp[2025]}，弃用`); delete p.primary2025; delete p.secondary2025; delete p.tertiary2025; }
  if (p.gdp[2025] == null) warn('省份缺 2025 GDP ' + provName[ad]);
}
// 国家统计局 2025 年统计公报：全国 GDP（对账用；分省合计与全国数不完全相等是统计制度所致）
let nbs2025 = null;
{
  const f = path.join(RAW, 'y2025/nbs_2025.html');
  if (fs.existsSync(f)) {
    const t = fs.readFileSync(f, 'utf8').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, '');
    const m = t.match(/全年国内生产总值(?:\[\d+\])?(\d+)亿元/);
    const m1 = t.match(/第一产业增加值(\d+)亿元/), m2 = t.match(/第二产业增加值(\d+)亿元/), m3 = t.match(/第三产业增加值(\d+)亿元/);
    if (m) nbs2025 = { gdp: +m[1], primary: m1 ? +m1[1] : null, secondary: m2 ? +m2[1] : null, tertiary: m3 ? +m3[1] : null };
  } else warn('缺国家统计局 2025 公报缓存 raw/economy/y2025/nbs_2025.html');
}
const provGrowth = (pad, y) => { const p = prov[pad]; if (!p) return null; const g = y === 2025 ? p.gdp2025p : p.gdp[y]; return g && p.gdp[2024] ? p.gdp[2024] / g : null; };

// ---------------- 2. Chen 栅格权重 ----------------
// 栅格在人烟稀少地区有明显的「噪声底」（西藏 2019 合计≈湖北），所以按若干阈值聚合（每像元减 t 后取正），
// 再用官方县级 GDP（广东/云南/湖北）校准：选使「地级市内县份额误差」最小的阈值。见第 4b 步。
const chen = JSON.parse(fs.readFileSync(path.join(RAW, 'chen2022/agg2019.json'), 'utf8'));
let chenCounty = {}, chenHexW = null, chenT = null; // 在 4b 中确定
const chenCity = {}; const chenProv = {};
let popCounty = null, blendW = null, blendCalib = null; // 4c：县级余额分配权重

// ---------------- 3. 地级记录 ----------------
const city = {}; // ad -> {cands:{field:[{v,year,src,rank}]}}
const add = (ad, field, v, year, src, rank) => {
  if (v == null || !Number.isFinite(v) || v < 0) return;
  ((city[ad] ||= {})[field] ||= []).push({ v, year, src, rank });
};
const SRC = {
  gd: { name: '广东统计年鉴2025', publisher: '广东省统计局', url: 'http://stats.gd.gov.cn/gdtjnj/content/post_4810393.html', year: 2024 },
  hb: { name: '湖北统计年鉴2025', publisher: '湖北省统计局', url: 'https://tjj.hubei.gov.cn/tjsj/sjkscx/tjnj/qstjnj/', year: 2024 },
  sd: { name: '山东统计年鉴2025', publisher: '山东省统计局', url: 'http://tjj.shandong.gov.cn/tjnj/nj2025/indexch.htm', year: 2024 },
  yn: { name: '云南统计年鉴2025', publisher: '云南省统计局', url: 'https://stats.yn.gov.cn/zwgk/zfxxgk/fdzdgknr/tjsj/tjnj/202605/t20260507_3052633.html', year: 2024 },
};
// 官方地级表: {prov, file, sheetRe?, cols:{field: idx}, scale?, src}
const GD = path.join(YB, 'guangdong2025/x/2025广东统计年鉴光盘内容/directory');
const YNd = path.join(YB, 'yunnan2025/x/2025云南统计年鉴');
const OFFICIAL_CITY = [
  { prov: '440000', src: 'gd', file: path.join(GD, '02/excel/02-24-0.xls'), sheetIdx: 0, cols: { gdp2024: 2, primary2024: 3, secondary2024: 4, tertiary2024: 5, industry2024: 8 } },
  { prov: '440000', src: 'gd', file: path.join(GD, '02/excel/02-15-1.xls'), cols: { gdp2023: 7, gdp2022: 6, gdp2021: 5, gdp2020: 4 } },
  { prov: '440000', src: 'gd', file: path.join(GD, '08/excel/08-03-0.xls'), sheetIdx: 0, cols: { fiscal2024: 10, fiscal2023: 9 } },
  { prov: '420000', src: 'hb', file: path.join(HB, '第01章  综合/0115-市、州生产总值（2024）.xls'), cols: { gdp2024: 2, primary2024: 3, secondary2024: 4, tertiary2024: 5 } },
  { prov: '420000', src: 'hb', file: path.join(HB, '第07章 财政和金融/0704-市州一般公共预算收入.xls'), cols: { fiscal2024: 15, fiscal2023: 14 } },
  { prov: '370000', src: 'sd', file: path.join(YB, 'shandong2025/02-06.xls'), cols: { gdp2023: 2, gdp2024: 4, primary2024: 8, secondary2024: 12, tertiary2024: 16, industry2024: 20, gdppc2024: 24 } },
  { prov: '370000', src: 'sd', file: path.join(YB, 'shandong2025/08-06.xls'), cols: { fiscal2024: 2 }, scale: 1e-4 },
  { prov: '530000', src: 'yn', file: path.join(YNd, '2.国民经济核算/二、国民经济核算(1-8).xlsx'), sheetRe: /^2-6/, cols: { gdp2024: 2, primary2024: 3, secondary2024: 4, tertiary2024: 5, industry2024: 7, gdppc2024: 12 } },
  { prov: '530000', src: 'yn', file: path.join(YNd, '5.公共财政/五、公共财政(1-5).xlsx'), sheetRe: /^5-4/, cols: { fiscal2023: 2, fiscal2024: 3 } },
];
const splitField = (f) => { const m = f.match(/^([a-z]+)(20\d\d)$/i); return [m[1], +m[2]]; };
function sheetsOf(cfg) {
  const books = readBook(cfg.file);
  if (cfg.sheetRe) return books.filter((b) => cfg.sheetRe.test(b.sheet));
  if (cfg.sheetIdx != null) return [books[cfg.sheetIdx]];
  return books;
}
const usedSources = new Set();
for (const cfg of OFFICIAL_CITY) {
  if (!fs.existsSync(cfg.file)) { warn('缺官方表 ' + cfg.file); continue; }
  let n = 0;
  for (const t of sheetsOf(cfg)) for (const r of t.rows) {
    if (/全省|全市|省级|总计|合计|^珠三角|^粤东|^粤西|^粤北|^东翼|^西翼|^山区|^沿海|^北部/.test(r.name)) continue;
    const ad = matchName(r.name, citiesOfProv[cfg.prov]); if (!ad) continue;
    for (const [f, idx] of Object.entries(cfg.cols)) {
      const [field, year] = splitField(f);
      const v = r.nums[idx]; if (v == null) continue;
      add(ad, field, v * (cfg.scale || 1), year, cfg.src, 1); n++;
    }
  }
  usedSources.add(cfg.src);
  log('official city', cfg.src, path.basename(cfg.file), n);
}

// 维基地级列表
const WIKI_CITY = [
  { page: '福建各地级市地区生产总值列表', year: 2024, cap: /2024年福建/, name: 0, gdp: 1, pc: 5 },
  { page: '河南各地级市地区生产总值列表', year: 2024, cap: /2024年河南/, name: 0, gdp: 1, pc: 5 },
  { page: '湖南各市州地区生产总值列表', year: 2024, cap: /2024年湖南/, name: 0, gdp: 2, gdp2023: 3, pc: 7 },
  { page: '黑龙江各地市地区生产总值列表', year: 2024, cap: /2024年黑龙江/, name: 0, gdp: 1, pc: 5 },
  { page: '广东各地级市地区生产总值列表', year: 2024, cap: /2024年广东/, name: 0, gdp: 1, pc: 5 },
  { page: '广东各地级市地区生产总值列表', year: 2023, cap: /2023年广东/, name: 0, gdp: 1, pc: 5 },
  { page: '吉林各市州地区生产总值列表', year: 2023, cap: /2023年吉林/, name: 0, gdp: 1, pc: 5 },
  { page: '江苏各地级市地区生产总值列表', year: 2023, cap: /2023年江苏/, name: 0, gdp: 1, pc: 5 },
  { page: '江苏各地级市地区生产总值列表', year: 2022, cap: /2022年江苏/, name: 0, gdp: 1, primary: 2, secondary: 3, tertiary: 4 },
  { page: '江西各地级市地区生产总值列表', year: 2023, cap: /2023年江西/, name: 0, gdp: 1, pc: 5 },
  { page: '辽宁各地级市地区生产总值列表', year: 2023, cap: /2023年辽宁/, name: 0, gdp: 1, pc: 5 },
  { page: '山西各地级市地区生产总值列表', year: 2022, cap: /2022年山西/, name: 0, gdp: 1, pc: 5 },
  { page: '云南各市州地区生产总值列表', year: 2022, cap: /2022年云南/, name: 0, gdp: 1, pc: 5 },
  { page: '湖南各市州地区生产总值列表', year: 2022, cap: /2022年湖南/, name: 0, gdp: 1, pc: 5 },
  { page: '中國地級市人均地區生產總值列表', year: 2024, cap: /2024年中国90城市/, name: 1, provCol: 3, gdp: 6, gdpScale: 0.01, pc: 4 },
];
const wikiPages = {};
const wikiTablesOf = (page) => {
  if (!wikiPages[page]) {
    const f = path.join(RAW, 'wiki', page + '.json');
    if (!fs.existsSync(f)) return [];
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    wikiPages[page] = { meta: { title: j.title, url: j.url, revid: j.revid, retrieved: j.retrieved }, tables: parseTables(j.html) };
  }
  return wikiPages[page].tables;
};
const allStatCities = Object.keys(C.cities).filter(isStatCity).map((ad) => ({ ad, name: C.cities[ad].name }));
const usedWiki = new Set();
for (const cfg of WIKI_CITY) {
  const ts = wikiTablesOf(cfg.page);
  const t = ts.find((x) => cfg.cap.test(x.caption) || cfg.cap.test(x.heading + x.caption));
  if (!t) { warn('维基表未找到 ' + cfg.page + ' ' + cfg.cap); continue; }
  // 页面所属省份
  const pm = cfg.page.match(/^(.+?)(各|省)/);
  const pad = pm ? matchName(pm[1], provList) : null;
  let n = 0;
  for (const r of t.rows) {
    const nm = String(r[cfg.name] || '').replace(/\[.*?\]/g, '');
    if (/(省|自治区|全省|合计|总计)$/.test(nm) || /^(珠江三角洲|粤东|粤西|粤北|苏南|苏中|苏北|全省)/.test(nm)) continue; // 省合计行（"吉林省" 不能匹配到吉林市）
    let ad = null;
    if (cfg.provCol != null) {
      const pa = matchName(String(r[cfg.provCol] || ''), provList);
      if (!pa) continue;
      ad = matchName(nm, citiesOfProv[pa]);
      if (!ad && ['110000', '120000', '310000', '500000'].includes(pa)) ad = pa;
    } else if (pad) ad = matchName(nm, citiesOfProv[pad]);
    if (!ad || (pad && ad === pad && !['110000', '120000', '310000', '500000'].includes(ad))) continue;
    if (!C.cities[ad]) continue;
    const g = wnum(r[cfg.gdp]); if (g != null) { add(ad, 'gdp', g * (cfg.gdpScale || 1), cfg.year, 'wiki:' + cfg.page, 2); n++; }
    if (cfg.gdp2023 != null) add(ad, 'gdp', wnum(r[cfg.gdp2023]), 2023, 'wiki:' + cfg.page, 2);
    if (cfg.pc != null) add(ad, 'gdppc', wnum(r[cfg.pc]), cfg.year, 'wiki:' + cfg.page, 2);
    for (const k of ['primary', 'secondary', 'tertiary']) if (cfg[k] != null) add(ad, k, wnum(r[cfg[k]]), cfg.year, 'wiki:' + cfg.page, 2);
  }
  usedWiki.add(cfg.page);
  log('wiki city', cfg.page, cfg.year, n);
}

// 维基旧年份表（2015–2021）：只用「城市 / 同表省合计」的份额，乘以省级 2024 GDP（用于仍缺 2022+ 数据的省份）
const WIKI_SHARE = [
  ['西藏各地市地区生产总值列表', /2015年西藏/], ['青海省各市州地区生产总值列表', /2015年青海/], ['宁夏各地级市地区生产总值列表', /2015年宁夏/],
  ['新疆各地州市地区生产总值列表', /2019年新疆/], ['甘肃各市州地区生产总值列表', /2015年甘肃/], ['陕西各地级市地区生产总值列表', /2015年陕西/],
  ['四川各市州地区生产总值列表', /2018年四川/], ['贵州各市州地区生产总值列表', /2020年贵州/], ['广西各地级市地区生产总值列表', /2021年广西/],
  ['海南各市县地区生产总值列表', /2021年海南/], ['河北各地级市地区生产总值列表', /2017年河北/], ['内蒙古各市盟地区生产总值列表', /2015年内蒙古/],
  ['浙江各地级市地区生产总值列表', /2020年浙江/],
];
for (const [page, cap] of WIKI_SHARE) {
  const t = wikiTablesOf(page).find((x) => cap.test(x.caption) || cap.test(x.heading + x.caption));
  if (!t) { warn('维基份额表未找到 ' + page); continue; }
  const pm = page.match(/^(.+?)(各|省各)/); const pad = matchName(pm[1].replace(/省$/, ''), provList);
  const provRow = t.rows.find((r) => matchName(String(r[0]).replace(/\(.*?\)|（.*?）/g, ''), provList) === pad && /(省|自治区)$/.test(String(r[0]).trim()));
  const tot = provRow ? wnum(provRow[1]) : null;
  if (!tot) { warn('份额表无省合计行 ' + page); continue; }
  let n = 0;
  for (const r of t.rows) {
    if (r === provRow) continue;
    const nm = String(r[0] || '');
    if (/(省|自治区)$/.test(nm)) continue;
    const ad = matchName(nm, citiesOfProv[pad]); if (!ad || ad === pad) continue;
    const g = wnum(r[1]); if (g == null) continue;
    add(ad, 'share', g / tot, t.year, 'wiki:' + page, 2); n++;
  }
  usedWiki.add(page);
  log('wiki share', page, t.year, n);
}

// 维基城市条目（信息框 + 正文）
const IB = path.join(RAW, 'infobox');
const infoboxMeta = {};
for (const ad of Object.keys(C.cities)) {
  if (!isStatCity(ad)) continue;
  const f = path.join(IB, ad + '.json.gz'); if (!fs.existsSync(f)) continue;
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
  infoboxMeta[ad] = { title: j.title, url: j.url, retrieved: j.retrieved };
  const ib = parseInfobox(j.wikitext);
  if (ib.gdp && ib.gdpYear) add(ad, 'gdp', ib.gdp, ib.gdpYear, 'wikiArticle', 3);
  if (ib.gdppc && ib.gdpYear) add(ad, 'gdppc', ib.gdppc, ib.gdpYear, 'wikiArticle', 3);
  for (const fct of extractBody(j.wikitext)) {
    if (!fct.year || fct.year < 2019) continue;
    const field = { gdpText: 'gdp', primary: 'primary', secondary: 'secondary', tertiary: 'tertiary', industryVA: 'industry', fiscalRev: 'fiscal' }[fct.key];
    add(ad, field, fct.value, fct.year, 'wikiText', 4);
  }
}

// 聚汇数据 2025 地级排行（各省一页；汇编各市 2025 统计公报）：rank 2（与维基列表同级），来源记为 'gotohui'
// 简称别名（DataV 全称剥不出来的）
const GH_ALIAS = { 巴州: '巴音郭楞蒙古自治州', 克州: '克孜勒苏柯尔克孜自治州', 博州: '博尔塔拉蒙古自治州', 伊犁州: '伊犁哈萨克自治州', 伊犁: '伊犁哈萨克自治州' };
const GH_CITY_FIELD = { gdp: 'gdp', renjun: 'gdppc', yshouru: 'fiscal', diyi: 'primary', dier: 'secondary', disan: 'tertiary' };
const ghCityId = {}; const ghYoy = {}; const ghUnmatched = [];
const MUNI_ADS = ['110000', '120000', '310000', '500000'];
for (const [pid, pname] of Object.entries(GH_PROV)) {
  const pad = matchName(pname, provList); if (!pad || MUNI_ADS.includes(pad)) continue;
  for (const [k, field] of Object.entries(GH_CITY_FIELD)) {
    // 海南没有地级排行页：省直辖市县 GDP 在「海南各区县排行」里（只有 GDP）
    const p = pid === GH_HAINAN ? (k === 'gdp' ? `/ranking/gdp/county/${pid}/2025` : null) : `/ranking/${k}/city/${pid}/2025`;
    if (!p) continue;
    const rows = ghRows(p);
    if (!rows) { if (k === 'gdp') warn('缺 2025 地级缓存 ' + p); continue; }
    ghUsedPages.add(p);
    for (const r of rows) {
      const nm = GH_ALIAS[r.name] || r.name;
      const ad = matchName(nm, citiesOfProv[pad]);
      if (!ad || ad === pad || !isStatCity(ad)) { if (k === 'gdp') ghUnmatched.push(pname + ':' + r.name); continue; }
      add(ad, field, r.value, 2025, 'gotohui', 2);
      if (k === 'gdp') { ghCityId[ad] = r.id; ghYoy[ad] = r.yoy; }
    }
  }
}
// 伊犁哈萨克自治州：聚汇的值是「全州」口径（含塔城地区、阿勒泰地区），DataV 654000 只是州直属部分 → 减去两地区；人均不可减，弃用
{
  const g = (ad, f) => (city[ad]?.[f] || []).find((c) => c.year === 2025 && c.src === 'gotohui');
  for (const f of ['gdp', 'fiscal', 'primary', 'secondary', 'tertiary']) {
    const y = g('654000', f), t = g('654200', f), a = g('654300', f);
    if (y && t && a) { log(`伊犁州 2025 ${f}: 全州 ${y.v} − 塔城 ${t.v} − 阿勒泰 ${a.v}`); y.v -= t.v + a.v; y.note = 'minus-tacheng-altay'; if (f === 'gdp') ghYoy['654000'] = null; }
    else if (y) { city['654000'][f] = city['654000'][f].filter((c) => c !== y); }
  }
  const pc = g('654000', 'gdppc'); if (pc) city['654000'].gdppc = city['654000'].gdppc.filter((c) => c !== pc);
}
if (ghUnmatched.length) warn('聚汇 2025 地级名称未匹配 ' + ghUnmatched.length + ': ' + ghUnmatched.join(' '));

// ---------------- 4. 县级官方 ----------------
const county = {}; // ad -> {field:{year:v, src}}
const cAdd = (ad, field, v, year, src) => { if (v == null || !Number.isFinite(v)) return; const o = ((county[ad] ||= {})[field] ||= {}); if (o[year] == null) { o[year] = v; o.src = src; } };
const OFFICIAL_COUNTY = [
  // 广东县级表分 3 个文件（-0 / -1 / -2 续表），列布局相同
  ...[0, 1, 2].flatMap((k) => [
    { prov: '440000', src: 'gd', file: path.join(GD, `23/excel/23-01-${k}.xls`), sheetIdx: 0, cols: { gdp2023: 2, gdp2024: 3 } },
    { prov: '440000', src: 'gd', file: path.join(GD, `23/excel/23-02-${k}.xls`), sheetIdx: 0, cols: { primary2024: 3, secondary2024: 5, tertiary2024: 7 } },
    { prov: '440000', src: 'gd', file: path.join(GD, `23/excel/23-12-${k}.xls`), sheetIdx: 0, cols: { fiscal2023: 2, fiscal2024: 3 }, scale: 1e-4 },
  ]),
  { prov: '420000', src: 'hb', file: path.join(HB, '第23章 县域经济主要指标/2301-0-县域经济主要指标（2024）.xls'), cols: { gdp2024: 2 } },
  { prov: '420000', src: 'hb', file: path.join(HB, '第23章 县域经济主要指标/2301-1-县域经济主要指标续2-3.xls'), cols: { fiscal2024: 4 } },
  { prov: '530000', src: 'yn', file: path.join(YNd, '18.县域经济概况/十八、县域经济概况(1-50).xlsx'), sheetRe: /^18-1/, cols: { gdp2024: 2, primary2024: 3, secondary2024: 4, tertiary2024: 5 } },
  { prov: '530000', src: 'yn', file: path.join(YNd, '18.县域经济概况/十八、县域经济概况(1-50).xlsx'), sheetRe: /^18-8/, cols: { fiscal2023: 8, fiscal2024: 9 } },
];
const unmatchedCounty = [];
for (const cfg of OFFICIAL_COUNTY) {
  if (!fs.existsSync(cfg.file)) { warn('缺官方县表 ' + cfg.file); continue; }
  let n = 0;
  for (const t of sheetsOf(cfg)) {
    let ctx = null;
    for (const r of t.rows) {
      if (/全省|总计|合计|本级|市辖区$|^市区$|^县域|^其中/.test(r.name)) continue;
      if (r.ctx) { const ca = matchName(r.ctx, citiesOfProv[cfg.prov]); if (ca) ctx = ca; }
      let ad = null;
      if (ctx) { const ex = (countiesOfCity[ctx] || []).find((c) => c.name === r.name); if (ex) ad = ex.ad; }
      if (!ad) {
        const ca = matchName(r.name, citiesOfProv[cfg.prov]);
        // 地级行（如 "昆明市"、"楚雄州"）——作为上下文，不作县值；不设区的地级市（东莞等）本身就是县级单位
        if (ca && C.byAdcode[ca] == null) { ctx = ca; continue; }
        if (ca && C.byAdcode[ca]) ad = ca;
      }
      if (!ad && ctx) ad = matchName(r.name, countiesOfCity[ctx] || []);
      if (!ad) { const m = matchName(r.name, countiesOfProv[cfg.prov]); if (m) ad = m; }
      if (!ad) { unmatchedCounty.push(provName[cfg.prov] + ':' + r.name); continue; }
      for (const [f, idx] of Object.entries(cfg.cols)) {
        const [field, year] = splitField(f);
        cAdd(ad, field, r.nums[idx] == null ? null : r.nums[idx] * (cfg.scale || 1), year, cfg.src); n++;
      }
    }
  }
  log('official county', cfg.src, path.basename(cfg.file), n);
}
// 维基县级条目信息框（目前只抓了直辖市区县 + 少量北京区）：2024 直接用，2020–2023/2025 按省份名义增速折算
// （2020/2021 为四经普口径，折算到 2024 五经普口径会有几个百分点误差；但远好于栅格/人口估算，用作直辖市核心区的锚点）
for (const ad of Object.keys(C.byAdcode)) {
  if (county[ad]?.gdp?.[2024] != null) continue;
  const f = path.join(IB, ad + '.json.gz'); if (!fs.existsSync(f) || C.cities[ad]) continue;
  const wt = JSON.parse(zlib.gunzipSync(fs.readFileSync(f))).wikitext;
  const ib = parseInfobox(wt);
  const pad = String(C.byAdcode[ad].prov);
  if (!ib.gdp || !ib.gdpYear || ib.gdpYear < 2020) { // 正文「2024年，万州区地区生产总值1222.36亿元」
    const b = extractBody(wt).filter((x) => x.key === 'gdpText' && x.year >= 2020).sort((p, q) => q.year - p.year)[0];
    if (b) { ib.gdp = b.value; ib.gdpYear = b.year; } else continue;
  }
  const gr = ib.gdpYear === 2024 ? 1 : [2020, 2021, 2022, 2023, 2025].includes(ib.gdpYear) ? provGrowth(pad, ib.gdpYear) : null;
  if (gr) { cAdd(ad, 'gdp', ib.gdp * gr, 2024, ib.gdpYear === 2024 ? 'wikiArticle' : 'wikiArticle-scaled-from-' + ib.gdpYear); }
}
// 直辖市大区锚点：从已下载的官方媒体报道中正则抽取（raw/economy/muni/），按省份名义增速折到 2024
// （滨海新区占天津 GDP 四成以上，但人口密度低、栅格又饱和，任何代理权重都会把它估成 1/4 左右，必须锚定）
const MUNI_ANCHORS = [
  { ad: '120116', file: 'xinhua_binhai_20260604.html', re: /2025年[^。]{0,30}地区生产总值达(\d+(?:\.\d+)?)亿元/, year: 2025, url: 'https://www.news.cn/fortune/20260604/97188b2b457b4423a3714a081c22c3cf/c.html', src: 'xinhua-2026-06-04' },
];
const muniAnchorSources = [];
for (const a of MUNI_ANCHORS) {
  const f = path.join(RAW, 'muni', a.file); if (!fs.existsSync(f)) { warn('缺锚点文件 ' + a.file); continue; }
  const m = fs.readFileSync(f, 'utf8').replace(/<[^>]+>/g, '').match(a.re); if (!m) { warn('锚点未匹配 ' + a.file); continue; }
  const gr = provGrowth(String(C.byAdcode[a.ad].prov), a.year); if (!gr) continue;
  if (county[a.ad]?.gdp) delete county[a.ad].gdp[2024];
  cAdd(a.ad, 'gdp', +m[1] * gr, 2024, 'news-scaled-from-' + a.year);
  muniAnchorSources.push({ ...a, value: +m[1], scaled2024: +m[1] * gr });
  log('锚点', C.byAdcode[a.ad].name, a.year, m[1], '→ 2024', (+m[1] * gr).toFixed(1));
}
if (unmatchedCounty.length) warn('县级表未匹配名称 ' + unmatchedCounty.length + ': ' + [...new Set(unmatchedCounty)].slice(0, 40).join(' '));

// ---------------- 4b. Chen 栅格阈值校准 ----------------
// 误差 = Σ_城市 GDP_c × ½Σ_i |官方份额_i − 栅格份额_i| / Σ GDP_c   （只用官方县级值覆盖 ≥3 个县的城市）
const calib = [];
{
  const sets = chen.byThreshold || [{ t: 0, hex: chen.hex, county: chen.county }];
  const groups = {};
  for (const [ad, k] of Object.entries(county)) { const g = k.gdp?.[2024]; if (g == null || g <= 0 || !['gd', 'hb', 'yn'].includes(k.gdp.src)) continue; const u = C.byAdcode[ad]; (groups[u.city] ||= []).push([ad, g]); }
  const usable = Object.entries(groups).filter(([, a]) => a.length >= 3);
  // 对照：按面积
  const errOf = (wf) => { let num = 0, den = 0; for (const [, a] of usable) { const S = a.reduce((s, [, g]) => s + g, 0); const W = a.reduce((s, [ad]) => s + wf(ad), 0); if (W <= 0) continue; let e = 0; for (const [ad, g] of a) e += Math.abs(g / S - wf(ad) / W); num += S * e / 2; den += S; } return num / den; };
  calib.push({ weight: 'area', err: errOf((ad) => C.byAdcode[ad].areaKm2) });
  let bestK = 0, bestE = Infinity;
  sets.forEach((s, k) => { const e = errOf((ad) => s.county[ad] || 0); calib.push({ weight: 'chen-t' + s.t, err: e }); if (e < bestE) { bestE = e; bestK = k; } });
  chenCounty = sets[bestK].county; chenHexW = Float64Array.from(sets[bestK].hex); chenT = sets[bestK].t;
  log('Chen 校准（误分配份额，越小越好）', calib.map((c) => c.weight + '=' + c.err.toFixed(3)).join(' '), '→ 选 t=' + chenT, '（' + usable.length + ' 个城市）');
  for (const [ad, v] of Object.entries(chenCounty)) { const u = C.byAdcode[ad]; chenCity[u.city] = (chenCity[u.city] || 0) + v; chenProv[u.prov] = (chenProv[u.prov] || 0) + v; }
  // 地级层面的同样检验（省内城市份额；只用全部城市实报的省）

  // ---- 4c. 县级「余额」分配权重：Chen 与人口的几何混合 w = chen^a · pop^b · (pop/area)^c ----
  // 只用 Chen 时：饱和的城市核心区（北京西城、上海黄浦、天津和平）被低估 5–10 倍，而郊区/油气田县
  // （顺义、松江、若羌、且末）被高估 2–5 倍。人口（七普 2020 县级常住人口）能把这两头都拉回来；
  // 人口密度项代表集聚经济（同样人口，城区产出更高）。指数在官方县级数据（广东/云南/湖北）上网格搜索。
  const popFileC = path.join(ROOT, 'data/layers/population.json');
  if (fs.existsSync(popFileC)) {
    try { const pj = JSON.parse(fs.readFileSync(popFileC, 'utf8')); popCounty = pj.county?.pop2020?.values || null; } catch (e) { warn('population.json 县级人口读取失败 ' + e.message); }
  }
  // Chen 为 0 的县加一个小底数（所在地级市县均值的 2%），否则几何混合会把它们清零
  const cityMeanChen = {};
  { const s = {}, n = {}; for (const [ad, u] of Object.entries(C.byAdcode)) { s[u.city] = (s[u.city] || 0) + (chenCounty[ad] || 0); n[u.city] = (n[u.city] || 0) + 1; } for (const k of Object.keys(s)) cityMeanChen[k] = s[k] / n[k]; }
  const chenF = (ad) => Math.max(chenCounty[ad] || 0, 0.02 * (cityMeanChen[C.byAdcode[ad].city] || 0), 1e-9);
  const popF = (ad) => Math.max(popCounty?.[ad] || 0, 1);
  const areaF = (ad) => Math.max(C.byAdcode[ad].areaKm2 || 0, 1);
  const mk = (a, b, c) => (ad) => chenF(ad) ** a * popF(ad) ** b * (popF(ad) / areaF(ad)) ** c;
  if (popCounty) {
    // 误差同时看全部校准城市与「仅市辖区」（核心区/郊区的分配正是要修的问题）
    const isDistrict = (ad) => /区$/.test(C.byAdcode[ad].name);
    const usableD = usable.map(([c, a]) => [c, a.filter(([ad]) => isDistrict(ad))]).filter(([, a]) => a.length >= 3);
    const errD = (wf) => { let num = 0, den = 0; for (const [, a] of usableD) { const S = a.reduce((s, [, g]) => s + g, 0); const W = a.reduce((s, [ad]) => s + wf(ad), 0); if (W <= 0) continue; let e = 0; for (const [ad, g] of a) e += Math.abs(g / S - wf(ad) / W); num += S * e / 2; den += S; } return num / den; };
    let bestB = null; const all = [];
    for (const a of [0, 0.25, 0.5, 0.75, 1]) for (const b of [0, 0.5, 0.75, 1, 1.25]) for (const c of [0, 0.15, 0.3, 0.5]) {
      if (a === 0 && b === 0 && c === 0) continue;
      const wf = mk(a, b, c); const e = errOf(wf), ed = errD(wf), score = (e + ed) / 2;
      all.push({ a, b, c, err: e, errDistricts: ed, score });
      if (!bestB || score < bestB.score) bestB = { a, b, c, err: e, errDistricts: ed, score };
      if (process.env.ECON_DEBUG) console.log("calib", a, b, c, e.toFixed(3), ed.toFixed(3), score.toFixed(3));
    }
    // 并列（得分差 < 0.002）时取 Chen 指数最大者：保留栅格对港区/开发区/工矿区的信号（如天津滨海新区）
    bestB = all.filter((x) => x.score < bestB.score + 0.002).sort((p, q) => q.a - p.a || p.score - q.score)[0];
    const chenOnly = mk(1, 0, 0); const popOnly = mk(0, 1, 0);
    blendCalib = { chosen: bestB, chenOnly: { err: errOf(chenOnly), errDistricts: errD(chenOnly) }, popOnly: { err: errOf(popOnly), errDistricts: errD(popOnly) }, nCities: usable.length, nCitiesDistricts: usableD.length };
    blendW = mk(bestB.a, bestB.b, bestB.c);
    log('县级余额权重校准: Chen-only err=' + blendCalib.chenOnly.err.toFixed(3) + '/区 ' + blendCalib.chenOnly.errDistricts.toFixed(3) + '; pop-only ' + blendCalib.popOnly.err.toFixed(3) + '/区 ' + blendCalib.popOnly.errDistricts.toFixed(3) + '; 选 chen^' + bestB.a + '·pop^' + bestB.b + '·dens^' + bestB.c + ' err=' + bestB.err.toFixed(3) + '/区 ' + bestB.errDistricts.toFixed(3));
  } else {
    warn('population 图层不存在：县级余额只能按 Chen 栅格分配（城市核心区严重低估、郊区高估）');
    blendW = (ad) => chenCounty[ad] || 0;
  }
}

// ---------------- 5. 地级合成（目标年 2024） ----------------
const best = (ad, field, year) => {
  const cs = (city[ad]?.[field] || []).filter((c) => c.year === year);
  if (!cs.length) return null; cs.sort((a, b) => a.rank - b.rank); return cs[0];
};
const SANE = [0.2, 5];
const out = {}; // ad -> merged record
const provOfCity = (ad) => String(C.cities[ad].prov);
const MUNI = ['110000', '120000', '310000', '500000'];
for (const ad of Object.keys(C.cities)) {
  if (!isStatCity(ad)) continue;
  const pad = provOfCity(ad);
  const o = out[ad] = { prov: pad };
  if (MUNI.includes(ad)) { // 直辖市 = 省级数据
    const p = prov[ad];
    Object.assign(o, { gdp2024: p.gdp[2024], gdp2023: p.gdp[2023], primary: p.primary, secondary: p.secondary, tertiary: p.tertiary, sectorYear: 2024, gdppc: p.gdppc, fiscal2024: p.fiscal[2024], fiscal2023: p.fiscal[2023], method: 'official-province', src: 'hb-appendix' });
    continue;
  }
  // Chen 期望值（只用于剔除离谱的正文抽取值）
  const expect = chenProv[pad] ? prov[pad]?.gdp[2024] * (chenCity[ad] || 0) / chenProv[pad] : null;
  const sane = (v, y) => { if (!expect) return true; const g = y === 2024 ? 1 : (provGrowth(pad, y) || 1); const r = v * g / expect; return r > SANE[0] && r < SANE[1]; };
  const pick = (field, year) => { const cs = (city[ad]?.[field] || []).filter((c) => c.year === year && (c.rank <= 2 || field !== 'gdp' || sane(c.v, c.year))); cs.sort((a, b) => a.rank - b.rank); return cs[0] || null; };
  // 非官方（rank>1）的 2024 值若与任一 2023 候选值相同，多半是把 2023 数据误标为 2024（如乌鲁木齐 4168.46）→ 丢弃
  const c23all = (city[ad]?.gdp || []).filter((c) => c.year === 2023).map((c) => c.v);
  let g24 = pick('gdp', 2024);
  if (g24 && g24.rank > 1 && c23all.some((v) => Math.abs(v - g24.v) < 0.06)) {
    warn(`${C.cities[ad].name} 2024 GDP ${g24.v}（${g24.src}）与 2023 值相同，疑为误标年份，弃用`);
    city[ad].gdp = city[ad].gdp.filter((c) => c !== g24); g24 = pick('gdp', 2024);
  }
  const g23 = pick('gdp', 2023);
  if (g24) { o.gdp2024 = g24.v; o.method = g24.rank >= 4 ? 'reported-wikitext' : g24.rank === 3 ? 'reported-wikiarticle' : 'reported'; o.src = g24.src; o.srcYear = 2024; }
  else {
    // 最近年份优先：2025/2023…2020 的实报值按省份名义增速折算；2015–2021 的维基表按「占全省份额 × 省级 2024」
    for (const y of [2025, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015]) {
      const c = pick('gdp', y); const gr = provGrowth(pad, y);
      const sh = (city[ad]?.share || []).find((s) => s.year === y);
      if (sh && (!c || c.rank > 2)) { o.gdp2024 = sh.v * prov[pad].gdp[2024]; o.method = 'share-from-' + y; o.src = sh.src; o.srcYear = y; o.srcShare = sh.v; break; }
      if (c && gr) { o.gdp2024 = c.v * gr; o.method = 'scaled-from-' + y; o.src = c.src; o.srcYear = y; o.srcValue = c.v; break; }
    }
  }
  if (g23) { o.gdp2023 = g23.v; o.src23 = g23.src; }
  // 三次产业：取最新的同年三项
  for (const y of [2024, 2023, 2022, 2021, 2020]) {
    const a = pick('primary', y), b = pick('secondary', y), c = pick('tertiary', y);
    if (a && b && c) {
      const s = a.v + b.v + c.v; const gy = pick('gdp', y);
      if (gy && Math.abs(s / gy.v - 1) > 0.03) continue; // 三产之和对不上 GDP：可能抽取有误
      Object.assign(o, { primary: a.v, secondary: b.v, tertiary: c.v, sectorYear: y, sectorSrc: a.src }); break;
    }
  }
  const ind = pick('industry', 2024) || pick('industry', 2023);
  if (ind && (ind.rank <= 2)) { o.industry = ind.v; o.industryYear = ind.year; }
  const pc = pick('gdppc', 2024); if (pc) o.gdppc = pc.v;
  const f24 = pick('fiscal', 2024), f23 = pick('fiscal', 2023);
  if (f24 && f24.rank <= 2) o.fiscal2024 = f24.v;
  if (f23 && f23.rank <= 2) o.fiscal2023 = f23.v;
}
// 省内对账：缺失城市按 Chen 份额分省内余额；统计省内合计 / 省级
const provCheck = {};
for (const pad of Object.keys(prov)) {
  if (MUNI.includes(pad) || NOSTATS.has(pad)) continue;
  const cs = Object.keys(out).filter((a) => out[a].prov === pad);
  const P24 = prov[pad].gdp[2024];
  // 固定：实报与按增速折算；浮动：旧份额估算 + 完全缺失（Chen 份额）——浮动部分按比例填满省级余额
  const fixed = cs.filter((a) => out[a].gdp2024 != null && !/^share/.test(out[a].method));
  const shareB = cs.filter((a) => /^share/.test(out[a].method || ''));
  const miss = cs.filter((a) => out[a].gdp2024 == null);
  for (const a of miss) { out[a].gdp2024 = P24 * (chenCity[a] || 0) / (chenProv[pad] || 1); out[a].method = 'chen-share'; }
  const sumFixed = fixed.reduce((s, a) => s + out[a].gdp2024, 0);
  const floating = [...shareB, ...miss];
  const sumFloat = floating.reduce((s, a) => s + out[a].gdp2024, 0);
  let rem = P24 - sumFixed;
  if (floating.length) {
    if (rem <= 0.02 * P24) { warn(`${provName[pad]} 已知城市合计 ${sumFixed.toFixed(0)} ≈/≥ 省级 ${P24}，浮动城市保持原估算`); }
    else { const f = rem / (sumFloat || 1); for (const a of floating) { out[a].gdp2024 *= f; out[a].floatFactor = f; } }
  }
  const sumAll = cs.reduce((s, a) => s + out[a].gdp2024, 0);
  provCheck[pad] = { cities: cs.length, reported: fixed.filter((a) => /^reported/.test(out[a].method)).length, scaled: fixed.filter((a) => /^scaled/.test(out[a].method)).length, share: shareB.length, estimated: miss.length, ratio: sumAll / P24, floatFactor: floating.length ? +(rem / (sumFloat || 1)).toFixed(3) : null };
}
for (const [pad, c] of Object.entries(provCheck)) {
  const s = `${provName[pad]}: ${c.cities} 市 (实报 ${c.reported}, 折算 ${c.scaled}, 旧份额 ${c.share}, Chen ${c.estimated}; 浮动系数 ${c.floatFactor}) 合计/省级=${c.ratio.toFixed(3)}`;
  log(s); if (Math.abs(c.ratio - 1) > 0.08) warn('省内合计偏差大 ' + s);
}

// ---------------- 5b. 地级合成（2025） ----------------
// 优先级：聚汇数据 2025 地级排行（汇编各市统计公报，rank 2）> 维基条目信息框注明 2025（rank 3）> 正文抽取（rank 4）
//         > 2024 值 × 本省 2025/2024 名义增速（scaled-from-2024，浮动）。每省浮动部分整体缩放使合计 = 省级 2025。
// 合理性：2025/2024 比值须在 [0.8, 1.25]（2024 为实报时）或 [0.5, 2]（2024 为估算时）之内，否则弃用该候选。
const provCheck2025 = {};
for (const [ad, o] of Object.entries(out)) {
  const pad = o.prov;
  if (MUNI.includes(ad)) {
    const p = prov[ad];
    Object.assign(o, { gdp2025: p.gdp[2025], method25: 'official-province', src25: 'wiki-province-2025', gdppc25: p.gdppc2025, fiscal2025: p.fiscal2025 });
    if (p.primary2025 != null) Object.assign(o, { primary25: p.primary2025, secondary25: p.secondary2025, tertiary25: p.tertiary2025 });
    if (p.gdp[2024]) o.growth25 = (p.gdp[2025] / p.gdp[2024] - 1) * 100;
    continue;
  }
  const expect = chenProv[pad] ? prov[pad]?.gdp[2025] * (chenCity[ad] || 0) / chenProv[pad] : null;
  // 2024 为官方年鉴值时比值须在 [0.8, 1.25]；2024 为维基实报时 [0.6, 1.6]；2024 本身是估算/由 2025 反折时 [0.5, 2]
  const est24 = !/^reported/.test(o.method || '') || o.srcYear === 2025;
  const [lo, hi] = est24 ? [0.5, 2] : ['gd', 'hb', 'sd', 'yn'].includes(o.src) ? [0.8, 1.25] : [0.6, 1.6];
  const cs = (city[ad]?.gdp || []).filter((c) => c.year === 2025).sort((a, b) => a.rank - b.rank);
  let got = null;
  for (const c of cs) {
    const r = c.v / o.gdp2024;
    if (!(r > lo && r < hi)) { warn(`${C.cities[ad].name} 2025 GDP ${c.v}（${c.src}）/2024 ${o.gdp2024.toFixed(0)} = ${r.toFixed(2)} 超出 [${lo}, ${hi}]，弃用`); continue; }
    if (c.rank >= 3 && expect && !(c.v / expect > SANE[0] && c.v / expect < SANE[1])) continue;
    got = c; break;
  }
  const gh = cs.find((c) => c.src === 'gotohui'); const wa = cs.find((c) => c.rank === 3);
  if (gh && wa && Math.abs(wa.v / gh.v - 1) > 0.03) warn(`${C.cities[ad].name} 2025 GDP 聚汇 ${gh.v} 与维基条目 ${wa.v} 相差 >3%（取 ${got?.src}）`);
  if (got) { o.gdp2025 = got.v; o.method25 = got.rank === 2 ? 'reported-compiled' : got.rank === 3 ? 'reported-wikiarticle' : 'reported-wikitext'; o.src25 = got.src; }
  else { o.gdp2025 = o.gdp2024 * (prov[pad].gdp[2025] / prov[pad].gdp[2024]); o.method25 = 'scaled-from-2024'; }
  if (got?.src === 'gotohui' && ghYoy[ad] != null) o.growth25 = ghYoy[ad];
  const one = (f) => { const c = (city[ad]?.[f] || []).find((x) => x.year === 2025 && x.rank <= 2); return c ? c.v : null; };
  const a = one('primary'), b = one('secondary'), c3 = one('tertiary');
  if (a != null && b != null && c3 != null && Math.abs((a + b + c3) / o.gdp2025 - 1) < 0.03 && /^reported/.test(o.method25)) Object.assign(o, { primary25: a, secondary25: b, tertiary25: c3 });
  o.gdppc25 = one('gdppc'); o.fiscal2025 = one('fiscal');
}
for (const pad of Object.keys(prov)) {
  if (MUNI.includes(pad) || NOSTATS.has(pad)) continue;
  const cs = Object.keys(out).filter((a) => out[a].prov === pad);
  const P25 = prov[pad].gdp[2025];
  const fixed = cs.filter((a) => /^reported/.test(out[a].method25));
  const floating = cs.filter((a) => !/^reported/.test(out[a].method25));
  const sumFixed = fixed.reduce((s, a) => s + out[a].gdp2025, 0);
  const sumFloat = floating.reduce((s, a) => s + out[a].gdp2025, 0);
  // 浮动（折算）城市整体缩放填满省级余额；若所需系数离谱（<0.7 或 >1.43，说明实报值之间口径重叠，如新疆地州与兵团师市），
  // 则不动浮动值，改为全省所有城市等比缩放到省级合计（method 加 -provscaled，仅在偏差 >3% 时）
  const rem = P25 - sumFixed; let ff = null, fa = null;
  const ffTry = floating.length && sumFloat > 0 ? rem / sumFloat : null;
  if (ffTry != null && ffTry >= 0.7 && ffTry <= 1.43) { ff = ffTry; for (const a of floating) { out[a].gdp2025 *= ff; out[a].floatFactor25 = ff; } }
  let sumAll = cs.reduce((s, a) => s + out[a].gdp2025, 0);
  if (Math.abs(sumAll / P25 - 1) > 0.03) {
    fa = P25 / sumAll; warn(`${provName[pad]} 2025 地级合计 ${sumAll.toFixed(0)} 与省级 ${P25} 偏差 >3%（浮动系数需 ${ffTry?.toFixed(2)}），全省城市等比缩放 ×${fa.toFixed(3)}`);
    for (const a of cs) { out[a].gdp2025 *= fa; out[a].method25 += '-provscaled'; out[a].provFactor25 = fa; }
    sumAll = P25;
  }
  provCheck2025[pad] = { cities: cs.length, reported: fixed.length, compiled: fixed.filter((a) => out[a].method25.startsWith('reported-compiled')).length, scaled: floating.length, ratio: sumAll / P25, floatFactor: ff == null ? null : +ff.toFixed(3), provFactor: fa == null ? null : +fa.toFixed(3) };
}
for (const [pad, c] of Object.entries(provCheck2025)) {
  const s = `2025 ${provName[pad]}: ${c.cities} 市 (实报 ${c.reported}[聚汇 ${c.compiled}], 折算 ${c.scaled}; 浮动系数 ${c.floatFactor}) 合计/省级=${c.ratio.toFixed(3)}`;
  log(s); if (Math.abs(c.ratio - 1) > 0.03) warn('2025 省内合计偏差大 ' + s);
}

// ---------------- 6. 县级 GDP（官方 + 锚点 + 混合权重估算） ----------------
const cty = {}; // ad -> {gdp2024, method, primary.., fiscal..}
for (const [cad, o] of Object.entries(out)) {
  const units = countiesOfCity[cad] || [];
  if (!units.length) continue;
  // 城市本身就是县级单位（东莞、中山、直管县等）
  if (units.length === 1 && units[0].ad === cad) { cty[cad] = { gdp2024: o.gdp2024, method: 'city=' + o.method }; continue; }
  const off = units.filter((u) => county[u.ad]?.gdp?.[2024] != null);
  let s = off.reduce((t, u) => t + county[u.ad].gdp[2024], 0);
  const rest = units.filter((u) => county[u.ad]?.gdp?.[2024] == null);
  let rem = o.gdp2024 - s;
  let fs_ = 1;
  if (off.length && s > o.gdp2024 * 1.02) {
    warn(`${C.cities[cad].name} 县级已知合计 ${s.toFixed(0)} > 地级 ${o.gdp2024.toFixed(0)}，按比例压到地级总量`);
    fs_ = o.gdp2024 / s; s = o.gdp2024; rem = 0;
  }
  for (const u of off) cty[u.ad] = { gdp2024: county[u.ad].gdp[2024] * fs_, method: /^(wiki|news)/.test(county[u.ad].gdp.src) ? county[u.ad].gdp.src : 'reported', src: county[u.ad].gdp.src };
  if (rest.length) {
    const wsum = rest.reduce((t, u) => t + blendW(u.ad), 0);
    if (rem < 0) rem = 0;
    const tag = popCounty ? 'est-chen-pop' : 'est-chen';
    for (const u of rest) {
      const w = wsum > 0 ? blendW(u.ad) / wsum : 1 / rest.length;
      cty[u.ad] = { gdp2024: rem * w, method: off.length ? tag + '-remainder' : tag };
    }
  }
}
// 三次产业：县级官方优先；否则用所在地级市的结构
for (const [ad, c] of Object.entries(cty)) {
  const k = county[ad]; const u = C.byAdcode[ad]; const o = out[u.city] || out[ad];
  if (k?.primary?.[2024] != null && k?.secondary?.[2024] != null && k?.tertiary?.[2024] != null) {
    c.primary = k.primary[2024]; c.secondary = k.secondary[2024]; c.tertiary = k.tertiary[2024]; c.sectorMethod = 'reported';
  } else if (o && o.primary != null) {
    const s = o.primary + o.secondary + o.tertiary;
    c.primary = c.gdp2024 * o.primary / s; c.secondary = c.gdp2024 * o.secondary / s; c.tertiary = c.gdp2024 * o.tertiary / s; c.sectorMethod = 'city-structure';
  } else if (prov[u.prov]?.primary != null) {
    const p = prov[u.prov]; const s = p.primary + p.secondary + p.tertiary;
    c.primary = c.gdp2024 * p.primary / s; c.secondary = c.gdp2024 * p.secondary / s; c.tertiary = c.gdp2024 * p.tertiary / s; c.sectorMethod = 'province-structure';
  }
  if (k?.fiscal?.[2024] != null) c.fiscal2024 = k.fiscal[2024];
  if (k?.gdp?.[2023] != null) c.gdp2023 = k.gdp[2023];
}

// ---------------- 6b. 县级 GDP 2025 ----------------
// 已知：聚汇数据「X 各区县 GDP 排行榜 2025」（汇编区县统计公报；开发区/新区等非行政单位不匹配，自动略过）。
// 其余县：按 2024 县值在本市「未知县」中的份额分配（地级 2025 − 已知县合计）。分配规则：
//   未知县预期 = 县 2024 × (地级 2025 / 地级 2024)；余额 ≥ 预期合计时未知县取预期，多出部分（开发区等未匹配单位的 GDP）
//   按 2025 值比例摊给本市市辖区（已知县因此偏离实报 >3% 的标 reported-compiled-adj）；余额不足时按份额缩小。
const ghCounty = {}; const ghCountyUnmatched = []; let ghCountyRejected = 0;
{
  const jobs = [...GH_MUNI.map((id) => [id, { '1': '110000', '3': '310000', '4': '120000', '6': '500000' }[id]]), ...Object.entries(ghCityId).map(([ad, id]) => [id, ad])];
  for (const [id, cad] of jobs) {
    const p = `/ranking/gdp/county/${id}/2025`; const rows = ghRows(p); if (!rows || !rows.length) continue;
    const units = countiesOfCity[cad] || []; if (units.length <= 1) continue;
    ghUsedPages.add(p);
    for (const r of rows) {
      const ad = matchName(r.name, units);
      if (!ad) { ghCountyUnmatched.push(C.cities[cad].name + ':' + r.name); continue; }
      const c24 = cty[ad]?.gdp2024; const off24 = cty[ad]?.method === 'reported';
      const rr = c24 ? r.value / c24 : null;
      // 合理性：单个区县不能超过地级 2025 的 95%（如聚汇把深圳龙华区的数挂到海口龙华区）；与 2024 比值：2024 为官方时 [0.75, 1.35]，为估算时 [0.15, 6]（估算本身可能差几倍，如苏州姑苏区）
      if (out[cad]?.gdp2025 && r.value > 0.95 * out[cad].gdp2025) { ghCountyRejected++; warn(`县 ${C.byAdcode[ad].name}（${C.cities[cad].name}）2025 ${r.value} > 地级 2025 的 95%，弃用`); continue; }
      if (rr != null && !(off24 ? rr > 0.75 && rr < 1.35 : rr > 0.15 && rr < 6)) { ghCountyRejected++; warn(`县 ${C.byAdcode[ad].name}（${C.cities[cad].name}）2025 ${r.value} / 2024 ${c24.toFixed(1)}${off24 ? '(实报)' : '(估算)'} = ${rr.toFixed(2)}，弃用`); continue; }
      ghCounty[ad] = r.value;
    }
  }
}
// 直辖市大区锚点（新闻报道）里本身就是 2025 年的值，直接作为县级 2025 已知值（聚汇没有时）
const countySrc25 = {};
for (const a of muniAnchorSources) if (a.year === 2025 && ghCounty[a.ad] == null) { ghCounty[a.ad] = a.value; countySrc25[a.ad] = 'news-2025'; }
if (ghCountyUnmatched.length) log('聚汇 2025 县级名称未匹配（多为开发区/新区等非行政单位）', ghCountyUnmatched.length + ':', ghCountyUnmatched.slice(0, 60).join(' '));
for (const [cad, o] of Object.entries(out)) {
  const units = countiesOfCity[cad] || []; if (!units.length) continue;
  if (units.length === 1 && units[0].ad === cad) { cty[cad].gdp2025 = o.gdp2025; cty[cad].method25 = 'city=' + o.method25; continue; }
  const known = units.filter((u) => ghCounty[u.ad] != null); const rest = units.filter((u) => ghCounty[u.ad] == null);
  let S = known.reduce((t, u) => t + ghCounty[u.ad], 0);
  let fk = 1;
  if (S > o.gdp2025 * 1.02) { warn(`${C.cities[cad].name} 2025 县级已知合计 ${S.toFixed(0)} > 地级 ${o.gdp2025.toFixed(0)}，按比例压到地级总量`); fk = o.gdp2025 / S; S = o.gdp2025; }
  for (const u of known) { cty[u.ad].gdp2025 = ghCounty[u.ad] * fk; cty[u.ad].method25 = countySrc25[u.ad] || 'reported-compiled'; }
  const rem = Math.max(0, o.gdp2025 - S);
  const city24 = o.gdp2024 || 1;
  const exp = rest.map((u) => (cty[u.ad]?.gdp2024 || 0) * o.gdp2025 / city24);
  const sumExp = exp.reduce((a, b) => a + b, 0);
  if (rest.length && (rem < sumExp || !known.length)) {
    const wsum = sumExp > 0 ? sumExp : rest.reduce((t, u) => t + blendW(u.ad), 0);
    rest.forEach((u, k) => { cty[u.ad].gdp2025 = rem * (sumExp > 0 ? exp[k] : blendW(u.ad)) / (wsum || 1); cty[u.ad].method25 = 'scaled'; });
  } else {
    rest.forEach((u, k) => { cty[u.ad].gdp2025 = exp[k]; cty[u.ad].method25 = 'scaled'; });
    // 未匹配单位（开发区、新区、园区等，多从市辖区划出）的 GDP：按 2025 值比例摊给本市的市辖区（没有市辖区时摊给全市）
    const extra = rem - sumExp;
    const dist = units.filter((u) => /区$/.test(C.byAdcode[u.ad].name)); const tgt = dist.length ? dist : units;
    const tot = tgt.reduce((t, u) => t + (cty[u.ad].gdp2025 || 0), 0);
    if (extra > 1e-9 && tot > 0) { const f = (tot + extra) / tot; for (const u of tgt) { cty[u.ad].gdp2025 *= f; if (f > 1.03 && /^(reported-compiled|news-2025)$/.test(cty[u.ad].method25)) cty[u.ad].method25 += '-adj'; } }
  }
}
// 三次产业 2025：种子 = 县 2024 结构 × 县 2025 GDP；地级有 2025 三产（聚汇/直辖市）的，在市内做 RAS 双向配平
// （行和 = 县 2025 GDP，列和 = 地级 2025 三产按县合计缩放）
for (const c of Object.values(cty)) {
  if (c.gdp2025 == null) continue;
  if (c.primary != null) { const s = c.primary + c.secondary + c.tertiary || 1; c.p25 = c.gdp2025 * c.primary / s; c.s25 = c.gdp2025 * c.secondary / s; c.t25 = c.gdp2025 * c.tertiary / s; c.sectorMethod25 = c.sectorMethod + '-2024'; }
}
let rasCities = 0;
for (const [cad, o] of Object.entries(out)) {
  if (o.primary25 == null) continue;
  const us = (countiesOfCity[cad] || []).map((u) => cty[u.ad]).filter((c) => c && c.p25 != null);
  if (!us.length) continue;
  const T = us.reduce((t, c) => t + c.gdp2025, 0); const s3 = o.primary25 + o.secondary25 + o.tertiary25;
  const col = [o.primary25, o.secondary25, o.tertiary25].map((v) => v * T / s3);
  for (const c of us) { if (c.p25 + c.s25 + c.t25 <= 0) { c.p25 = c.gdp2025 * col[0] / T; c.s25 = c.gdp2025 * col[1] / T; c.t25 = c.gdp2025 * col[2] / T; } }
  for (let it = 0; it < 30; it++) {
    const keys = ['p25', 's25', 't25'];
    keys.forEach((k, j) => { const s = us.reduce((t, c) => t + c[k], 0); if (s > 0) for (const c of us) c[k] *= col[j] / s; });
    for (const c of us) { const s = c.p25 + c.s25 + c.t25; if (s > 0) for (const k of keys) c[k] *= c.gdp2025 / s; }
  }
  for (const c of us) c.sectorMethod25 = c.sectorMethod === 'reported' ? 'reported-2024-ras-city2025' : 'city2025-ras';
  rasCities++;
}
log('2025 三次产业：' + rasCities + ' 个地级单位用 2025 地级结构 RAS 配平，其余沿用 2024 结构');

// ---------------- 7. hex 摊分 ----------------
let popW = null, weightNote;
const popFile = path.join(ROOT, 'data/layers/population.json');
if (fs.existsSync(popFile)) {
  try { const pj = JSON.parse(fs.readFileSync(popFile, 'utf8')); if (pj.hex?.pop?.values?.length === N) { popW = Float64Array.from(pj.hex.pop.values, (v) => v || 0); weightNote = '县内按人口（population 图层 hex.pop）摊分'; } } catch (e) { warn('population.json 读取失败 ' + e.message); }
}
const chenHex = chenHexW;
if (!popW) weightNote = `县内按 Chen et al. 2022 1km GDP 栅格（2019，噪声底 t=${chenT}）摊分（population 图层尚不存在）；栅格为 0 时按面积`;
// 2025 起 hex 不再做省级缩放：hex 合计 = 县级合计 = 地级合计（各省地级实报合计与省级 GDP 的小差异保留，见 province.cityGdpSumRatio2025）。
// provScale 只用于记录「省级 / 县级合计」。
const provScale = {};
for (const pad of Object.keys(prov)) {
  if (NOSTATS.has(pad)) continue;
  const s = Object.entries(cty).filter(([a]) => String(C.byAdcode[a].prov) === pad).reduce((t, [, c]) => t + (c.gdp2025 || 0), 0);
  provScale[pad] = s > 0 ? prov[pad].gdp[2025] / s : 1;
}
const hexGdp = new Float64Array(N), hexPri = new Float64Array(N), hexSec = new Float64Array(N), hexTer = new Float64Array(N), hexHasData = new Uint8Array(N);
for (const [ad, c] of Object.entries(cty)) {
  const u = C.byAdcode[ad]; const hw = u.hexes; if (!hw.length || c.gdp2025 == null) continue;
  const sc = 1;
  const w = hw.map(({ hex, w }) => (popW ? popW[hex] : chenHex[hex]) * w);
  let tot = w.reduce((a, b) => a + b, 0);
  const ww = tot > 0 ? w.map((x) => x / tot) : hw.map(({ w }) => w);
  hw.forEach(({ hex }, k) => {
    hexGdp[hex] += c.gdp2025 * sc * ww[k];
    if (c.p25 != null) { hexPri[hex] += c.p25 * sc * ww[k]; hexSec[hex] += c.s25 * sc * ww[k]; hexTer[hex] += c.t25 * sc * ww[k]; }
    hexHasData[hex] = 1;
  });
}
const hexArr = (a) => roundArr(Array.from(a, (v, i) => (hexHasData[i] ? v : null)), 4);
const hexDensity = Array.from(hexGdp, (v, i) => (hexHasData[i] && G.hexes[i].land > 0 ? v / (541.3 * G.hexes[i].land) : null));
const totalHex = hexGdp.reduce((a, b) => a + b, 0);
const totalCounty2025 = Object.values(cty).reduce((t, c) => t + (c.gdp2025 || 0), 0);
const totalProv2025 = Object.keys(provScale).reduce((s, p) => s + prov[p].gdp[2025], 0);
const totalSect = [hexPri, hexSec, hexTer].map((a) => a.reduce((x, y) => x + y, 0));
log('hex GDP 2025 total 亿元', totalHex.toFixed(0), 'Σ县级', totalCounty2025.toFixed(0), 'Σ省级', totalProv2025.toFixed(0), '国家统计局全国', nbs2025?.gdp, '三产 hex 合计', totalSect.map((v) => v.toFixed(0)).join('/'));
const provScaleDev = Object.entries(provScale).filter(([, v]) => Math.abs(v - 1) > 1e-6).map(([p, v]) => provName[p] + ' ' + v.toFixed(4));
if (provScaleDev.length) log('2025 省级 / 县级合计（hex 未缩放）：' + provScaleDev.join(', '));

// ---------------- 8. 图层 ----------------
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : +Number(v).toPrecision(5));
// 金额（亿元）保留两位小数，不按有效数字取整（如广东 145,846.8 不应变成 145,850）
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const rr = (unit) => (unit === '亿元' ? r2 : r4);
const col = (label, unit, values, desc) => ({ label, unit, ...(desc ? { desc } : {}), values });
const cityCols = {}; const C_ = (k, label, unit, desc, f) => { const v = {}; for (const [ad, o] of Object.entries(out)) { const x = f(o, ad); if (x != null && (typeof x !== 'number' || Number.isFinite(x))) v[ad] = typeof x === 'number' ? rr(unit)(x) : x; } cityCols[k] = col(label, unit, v, desc); };
C_('gdp2025', '地区生产总值 2025', '亿元', '聚汇数据汇编的各市 2025 统计公报数 > 维基条目注明 2025 年的值；其余 = 2024 值 × 本省名义增速，再按省内余额缩放（见 gdpMethod2025）；直辖市 = 省级', (o) => o.gdp2025);
C_('gdpMethod2025', '2025 GDP 取得方式', '', 'reported-compiled=聚汇数据（gotohui）各省地级市 2025 排行（汇编各市统计公报）；reported-wikiarticle=维基城市条目信息框；reported-wikitext=维基条目正文抽取；scaled-from-2024=gdp2024 × 本省 2025/2024 名义增速后按省内余额缩放（估算）；official-province=直辖市取省级', (o) => o.method25);
C_('gdpSource2025', '2025 GDP 来源', '', 'gotohui=聚汇数据排行榜页（URL 见 sources）；wikiArticle/wikiText=维基城市条目；wiki-province-2025=维基分省 2025 表；估算时为空', (o) => o.src25);
C_('gdpGrowthNominal2025', '2025 名义增长', '%', '聚汇数据排行榜「同比」列（与 2025 值同一来源、同一口径）；直辖市 = 省级 2025/2024；其余为空', (o) => o.growth25);
C_('primaryShare2025', '第一产业占比 2025', '%', '聚汇数据 2025 地级三次产业（三项之和与 GDP 差 <3%）；直辖市取省级', (o) => (o.primary25 != null ? 100 * o.primary25 / (o.primary25 + o.secondary25 + o.tertiary25) : null));
C_('secondaryShare2025', '第二产业占比 2025', '%', '', (o) => (o.primary25 != null ? 100 * o.secondary25 / (o.primary25 + o.secondary25 + o.tertiary25) : null));
C_('tertiaryShare2025', '第三产业占比 2025', '%', '', (o) => (o.primary25 != null ? 100 * o.tertiary25 / (o.primary25 + o.secondary25 + o.tertiary25) : null));
C_('fiscalRevenue2025', '一般公共预算收入 2025', '亿元', '聚汇数据各省地级市 2025 排行；直辖市取省级', (o) => o.fiscal2025);
C_('gdp2024', '地区生产总值 2024', '亿元', '官方年鉴/维基列表实报值；无 2024 实报值的按省份名义增速由最近年份折算（见 gdpMethod）；完全缺失的按 Chen 栅格份额分配省内余额', (o) => o.gdp2024);
C_('gdp2023', '地区生产总值 2023', '亿元', '仅实报值（官方年鉴或维基列表）', (o) => o.gdp2023);
C_('gdpMethod', '2024 GDP 取得方式', '', 'reported=官方年鉴/维基列表实报；reported-wikiarticle=维基城市条目信息框（较低可信）；reported-wikitext=维基条目正文抽取（低可信）；scaled-from-YYYY=由该年实报值按省份名义增速折算；share-from-YYYY=旧年份占全省份额×省级2024；chen-share=Chen 栅格份额估算', (o) => o.method);
C_('gdpSource', '2024 GDP 来源', '', 'gd/hb/sd/yn=省统计年鉴2025；wiki:页面名=维基百科列表；wikiArticle/wikiText=维基城市条目', (o) => o.src || (o.method === 'official-province' ? 'hb-appendix' : 'chen'));
// 只在 2024 与 2023 来自同一张表（同一口径/版本：省年鉴 2025 或同一维基表）时计算；混用五经普修订前后的数会失真
C_('gdpGrowthNominal', '2024 名义增长', '%', '由 gdp2024/gdp2023 计算；仅当两年数值来自同一来源表（同一核算版本，五经普修订后）时给出', (o) => (o.gdp2023 && /^reported/.test(o.method || '') && o.src === o.src23 && !/^wiki(Article|Text)$/.test(o.src) ? (o.gdp2024 / o.gdp2023 - 1) * 100 : null));
C_('primaryShare', '第一产业占比', '%', '三次产业增加值结构（sectorYear 年）', (o) => (o.primary != null ? 100 * o.primary / (o.primary + o.secondary + o.tertiary) : null));
C_('secondaryShare', '第二产业占比', '%', '', (o) => (o.primary != null ? 100 * o.secondary / (o.primary + o.secondary + o.tertiary) : null));
C_('tertiaryShare', '第三产业占比', '%', '', (o) => (o.primary != null ? 100 * o.tertiary / (o.primary + o.secondary + o.tertiary) : null));
C_('sectorYear', '三次产业数据年份', '年', '', (o) => o.sectorYear);
C_('industryVA', '工业增加值', '亿元', '全部工业增加值（官方年鉴，2024；广东/山东/云南）', (o) => o.industry);
C_('gdpPerCapita', '人均地区生产总值（最新）', '元', '2025 年优先（聚汇数据汇编的 2025 统计公报数），没有时用 2024 年官方年鉴或维基列表实报值；年份见 gdpPerCapitaYear', (o) => o.gdppc25 ?? o.gdppc);
C_('gdpPerCapitaYear', '人均 GDP 数据年份', '年', '', (o) => (o.gdppc25 != null ? 2025 : o.gdppc != null ? 2024 : null));
C_('gdpPerCapita2024', '人均地区生产总值 2024', '元', '官方年鉴或维基列表实报值', (o) => o.gdppc);
C_('fiscalRevenue2024', '一般公共预算收入 2024', '亿元', '官方年鉴（广东/湖北/山东/云南）+ 直辖市', (o) => o.fiscal2024);
C_('fiscalRevenue2023', '一般公共预算收入 2023', '亿元', '', (o) => o.fiscal2023);
C_('fiscalToGdp', '一般公共预算收入/GDP', '%', '', (o) => (o.fiscal2024 && o.gdp2024 ? 100 * o.fiscal2024 / o.gdp2024 : null));

const countyCols = {}; const K_ = (k, label, unit, desc, f) => { const v = {}; for (const [ad, o] of Object.entries(cty)) { const x = f(o, ad); if (x != null && (typeof x !== 'number' || Number.isFinite(x))) v[ad] = typeof x === 'number' ? rr(unit)(x) : x; } countyCols[k] = col(label, unit, v, desc); };
K_('gdp2025', '地区生产总值 2025', '亿元', '聚汇数据各区县 2025 排行（汇编区县公报）；其余 = 县 2024 在本市的份额 × 地级 2025（见 gdpMethod2025）', (o) => o.gdp2025);
K_('gdpMethod2025', '县级 2025 GDP 取得方式', '', 'reported-compiled=聚汇数据区县 2025 排行；reported-compiled-adj=同上，但为摊入开发区等未匹配单位的 GDP（摊给本市市辖区）放大 >3%；news-2025=新闻报道的 2025 值（天津滨海新区）；scaled=地级 2025 余额按县 2024 份额分配（估算）；city=…=县级单位即地级市', (o) => o.method25);
K_('gdp2024', '地区生产总值 2024', '亿元', '广东/湖北(县域)/云南为官方实报；其余按 Chen 2022 栅格与七普人口的混合权重在地级市内估算（见 gdpMethod）', (o) => o.gdp2024);
K_('gdp2023', '地区生产总值 2023（实报）', '亿元', '广东', (o) => o.gdp2023);
K_('gdpMethod', '县级 GDP 取得方式', '', 'reported=官方年鉴；wiki*=维基条目；est-chen-pop(-remainder)=地级 GDP（减去已知县）按 chen^a·pop^b·密度^c 混合权重估算（指数见 meta.countyWeightCalibration）；city=…=县级单位即地级市', (o) => o.method);
K_('secondaryShare', '第二产业占比', '%', '县级实报（广东/云南）或沿用地级市结构', (o) => (o.primary != null ? 100 * o.secondary / (o.primary + o.secondary + o.tertiary) : null));
K_('tertiaryShare', '第三产业占比', '%', '', (o) => (o.primary != null ? 100 * o.tertiary / (o.primary + o.secondary + o.tertiary) : null));
K_('fiscalRevenue2024', '一般公共预算收入 2024', '亿元', '官方年鉴（广东/湖北/云南）', (o) => o.fiscal2024);
K_('gdpPerKm2', 'GDP 地均 2025', '万元/km²', 'gdp2025 ÷ 县面积（2025 版起改为 2025 年口径）', (o, ad) => (C.byAdcode[ad].areaKm2 > 0 && o.gdp2025 != null ? o.gdp2025 * 1e4 / C.byAdcode[ad].areaKm2 : null));

const provCols = {}; const PR = (k, label, unit, desc, f) => { const v = {}; for (const [ad, p] of Object.entries(prov)) { const x = f(p, ad); if (x != null && Number.isFinite(x)) v[ad] = rr(unit)(x); } provCols[k] = col(label, unit, v, desc); };
PR('gdp2024', '地区生产总值 2024', '亿元', '国家统计局分省数据（经《湖北统计年鉴2025》附录转载）', (p) => p.gdp[2024]);
PR('gdp2023', '地区生产总值 2023', '亿元', '维基百科分省表（百万元÷100）', (p) => p.gdp[2023]);
PR('gdp2025p', '地区生产总值 2025（初步）', '亿元', '维基百科分省表（与 gdp2025 相同，保留旧键）', (p) => p.gdp2025p);
PR('gdp2025', '地区生产总值 2025', '亿元', '各省 2025 年统计公报初步核算数（经聚汇数据汇编，精确到 0.1 亿元；已与维基百科「2025年名义GDP」分省表核对，差异 < 0.2‰）', (p) => p.gdp[2025]);
PR('primary2025', '第一产业增加值 2025', '亿元', '聚汇数据汇编的各省 2025 统计公报数（三项之和 = GDP）', (p) => p.primary2025);
PR('secondary2025', '第二产业增加值 2025', '亿元', '同上', (p) => p.secondary2025);
PR('tertiary2025', '第三产业增加值 2025', '亿元', '同上', (p) => p.tertiary2025);
PR('gdpPerCapita2025', '人均地区生产总值 2025', '元', '聚汇数据汇编的各省 2025 统计公报数', (p) => p.gdppc2025);
PR('fiscalRevenue2025', '一般公共预算收入 2025', '亿元', '聚汇数据汇编的各省 2025 财政决算/公报数', (p) => p.fiscal2025);
PR('cityGdpSumRatio2025', '地级合计/省级 2025', '', '本管线合成的地级 2025 GDP 合计 ÷ 省级 2025', (p, ad) => provCheck2025[ad]?.ratio);
PR('primary2024', '第一产业增加值 2024', '亿元', '', (p) => p.primary);
PR('secondary2024', '第二产业增加值 2024', '亿元', '', (p) => p.secondary);
PR('tertiary2024', '第三产业增加值 2024', '亿元', '', (p) => p.tertiary);
PR('gdpPerCapita2024', '人均地区生产总值 2024', '元', '', (p) => p.gdppc);
PR('fiscalRevenue2024', '一般公共预算收入 2024', '亿元', '', (p) => p.fiscal[2024]);
PR('fiscalRevenue2023', '一般公共预算收入 2023', '亿元', '', (p) => p.fiscal[2023]);
PR('cityGdpSumRatio', '地级合计/省级', '', '本管线合成的地级 2024 GDP 合计 ÷ 省级；hex 层已按此比例抹平', (p, ad) => provCheck[ad]?.ratio);

const ghManifest = fs.existsSync(path.join(RAW, 'y2025/manifest.json')) ? JSON.parse(fs.readFileSync(path.join(RAW, 'y2025/manifest.json'), 'utf8')) : {};
const ghRetrieved = Object.values(ghManifest).map((m) => m.retrieved).sort().pop() || TODAY;
const ghUsedList = [...ghUsedPages].sort();
const sources = [
  { name: '中华人民共和国2025年国民经济和社会发展统计公报', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html', license: '政府公开信息', retrieved: ghManifest['nbs_2025.html']?.retrieved || TODAY, year: 2025, note: '全国 GDP ' + (nbs2025?.gdp ?? '?') + ' 亿元（对账用）' },
  { name: '聚汇数据（gotohui.com）2025 排行榜：各省 GDP/三次产业/人均/一般公共预算收入；各省地级市 GDP/人均/财政/三次产业；各地级市区县 GDP', publisher: '福州标点文化传播有限公司（汇编各省市统计局公报/统计数据）', url: 'https://www.gotohui.com/ranking?category=gdp', license: '第三方汇编（事实数据）', retrieved: ghRetrieved, year: 2025, note: ghUsedList.length + ' 个页面，如 ' + ghUrl('/ranking/gdp/city/7/2025') + '、' + ghUrl('/ranking/gdp/county/1/2025') + '；完整列表与抓取日期见 raw/economy/y2025/manifest.json', pages: ghUsedList.map(ghUrl) },
  { name: '湖北统计年鉴2025（附录：全国分省主要指标；市州与县域经济表）', publisher: '湖北省统计局', url: SRC.hb.url, file: 'http://tjj.hubei.gov.cn/tjsj/sjkscx/tjnj/qstjnj/202601/P020260114553839802144.zip', license: '政府公开信息', retrieved: TODAY, year: 2024 },
  { name: '广东统计年鉴2025（各市、各县区 GDP/三次产业/财政）', publisher: '广东省统计局', url: SRC.gd.url, license: '政府公开信息', retrieved: TODAY, year: 2024 },
  { name: '山东统计年鉴2025（2-6 各市地区生产总值；8-6 各市一般公共预算收入）', publisher: '山东省统计局', url: SRC.sd.url, license: '政府公开信息', retrieved: TODAY, year: 2024 },
  { name: '云南统计年鉴2025（2-6 各州市；18-1/18-8 各州市县）', publisher: '云南省统计局', url: SRC.yn.url, license: '政府公开信息', retrieved: TODAY, year: 2024 },
  ...[...usedWiki, '中华人民共和国省级行政区地区生产总值列表'].map((p) => { const m = wikiPages[p]?.meta || {}; return { name: '维基百科：' + p, publisher: 'Wikipedia (zh)', url: m.url || 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(p), revid: m.revid, license: 'CC BY-SA 4.0', retrieved: m.retrieved || TODAY }; }),
  { name: '维基百科各地级行政区条目（信息框 GDP/GDP_as_of 与正文统计公报摘录）', publisher: 'Wikipedia (zh)', url: 'https://zh.wikipedia.org/', license: 'CC BY-SA 4.0', retrieved: TODAY, note: `${Object.keys(infoboxMeta).length} 个条目，标题与链接见 raw/economy/infobox/*.json.gz` },
  ...muniAnchorSources.map((a) => ({ name: '直辖市区级锚点：' + C.byAdcode[a.ad].name + ' ' + a.year + ' 年 GDP ' + a.value + ' 亿元（' + a.src + '）', publisher: '新华网', url: a.url, license: '新闻报道（事实数据）', retrieved: TODAY, year: a.year, note: '按天津名义增速折到 2024：' + a.scaled2024.toFixed(1) })),
  { name: '第七次全国人口普查县级常住人口（data/layers/population.json county.pop2020）', publisher: '本项目 population 图层', url: 'data/layers/population.json', license: '见 population 图层', retrieved: TODAY, year: 2020, note: '县级余额分配权重 chen^a·pop^b·密度^c 的人口项' },
  { name: 'Global 1 km × 1 km gridded revised real GDP 1992–2019 (Chen et al. 2022, Sci Data 9:202)', publisher: 'figshare', url: 'https://doi.org/10.6084/m9.figshare.17004523', license: 'CC BY 4.0', retrieved: TODAY, year: 2019, note: '仅作空间分配权重' },
];

const layer = {
  id: 'economy', title: '经济（金币）', year: '2025',
  sources,
  hex: {
    gdp: col('GDP 2025', '亿元', hexArr(hexGdp), `2025 年地区生产总值摊到 hex。地级 2025（聚汇数据汇编的统计公报数，缺失的由 2024 按省增速折算）→ 县：区县 2025 排行优先，否则按县 2024 在本市的份额（县 2024 本身为官方值或 Chen 2022 栅格×七普人口混合权重估算）；${weightNote}；hex 合计 = 县级合计 = 地级合计（与省级 2025 GDP 的差异见 province.cityGdpSumRatio2025，一般 <1%）。`),
    gdpDensity: col('GDP 地均 2025', '亿元/km²', roundArr(hexDensity, 3), 'gdp（2025）÷ hex 内中国陆地面积'),
    gdpPrimary: col('第一产业增加值 2025', '亿元', hexArr(hexPri), '县 2025 GDP × 县 2024 结构（县级实报或沿用地级市/省结构）；地级有 2025 三次产业的，在市内 RAS 配平到地级 2025 结构'),
    gdpSecondary: col('第二产业增加值 2025', '亿元', hexArr(hexSec), '同上；《文明》生产力的参考量之一'),
    gdpTertiary: col('第三产业增加值 2025', '亿元', hexArr(hexTer), '同上'),
  },
  county: countyCols,
  city: cityCols,
  province: provCols,
  civ: {
    gold: '金币 = GDP。建议 hex 金币产出 = round(log2(1 + gdp/10))，上海浦东/深圳南山级别 hex ≈ 10+，西部空旷 hex ≈ 0；城市金币取 city.gdp2025（2024 口径保留在 city.gdp2024）。',
    goldPerCitizen: '人均 GDP（city.gdpPerCapita）可作为「每市民金币」或宜居度的输入。',
    districts: '第三产业占比高（>70%）→ 商业中心；第二产业占比高（>50%）且工业增加值大 → 工业区；第一产业占比高（>20%）→ 农业/食物导向城市。',
    tradeCapital: '一般公共预算收入 / GDP 高 → 「财政强市」，可作为政府广场 / 外交加成。',
    wonders: '万亿 GDP 城市（city.gdp2025 ≥ 10000）可列为「经济奇观」候选：按 GDP 排名取前 N。',
  },
  meta: { warnings, provCheck, provCheck2025, national2025: { nbs: nbs2025, sumProvinces: totalProv2025, sumCounties: totalCounty2025, sumHex: totalHex }, coverage2025: (() => { const cnt = (o, k) => Object.values(o).reduce((m, x) => { const v = x[k] ?? 'none'; m[v] = (m[v] || 0) + 1; return m; }, {}); return { city: cnt(out, 'method25'), county: cnt(cty, 'method25'), countyRejected: ghCountyRejected }; })(), weightNote, chenCalibration: calib, chenThreshold: chenT, countyWeightCalibration: blendCalib },
};
const file = writeLayer('economy', layer);
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB');
