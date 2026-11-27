// census 领域：第七次全国人口普查（2020）人口结构 → data/layers/census.json
// 读 raw/census/ 下的缓存（先运行 node pipeline/census-fetch.mjs 下载），可重复运行。
//  - 省级：国家统计局《中国人口普查年鉴-2020》（全部数据 + 长表 10% 抽样）
//  - 县/区级：已能获取网络版《XX省人口普查年鉴-2020》的省份（同一模板 xls）
//  - 地市级（部分县级）：各省第七次人口普查公报（人口受教育情况）HTML 表格
// 每个 hex 取所属县 → 地市 → 省 中最细一级的可得数值（*Res 字段记录分辨率 3=县 2=地市 1=省）。
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import * as cheerio from 'cheerio';
import iconv from 'iconv-lite';
import zlib from 'node:zlib';
import { ROOT, loadGrid, loadCounties, writeLayer, roundArr } from '../lib/grid.mjs';
import { YEARBOOKS, BULLETINS } from './census-fetch.mjs';
import { pdfLines } from './census-pdf.mjs';

const RAW = path.join(ROOT, 'raw/census');
const grid = loadGrid();
const C = loadCounties();
const TODAY = '2026-11-26';
const log = { unmatched: {}, notes: [], dropped: [] };
const nn = (s) => String(s ?? '').replace(/[\s　]/g, '');
const num = (x) => (x === '' || x == null || x === '-' ? null : (typeof x === 'number' ? x : (Number.isFinite(+String(x).replace(/,/g, '')) ? +String(x).replace(/,/g, '') : null)));

// ---------------------------------------------------------------- 行政区索引
const PROVS = {}; // adcode -> name
for (const u of Object.values(C.byAdcode)) PROVS[u.prov] = u.provName;
for (const [ad, c] of Object.entries(C.cities)) if (c.kind === 'province' || c.kind === 'municipality') PROVS[c.prov] = c.provName;
const citiesOf = {}; // prov -> [{ad,name}]
for (const [ad, c] of Object.entries(C.cities)) (citiesOf[c.prov] ||= []).push({ ad: String(ad), name: c.name, kind: c.kind });
const countiesOf = {}; // city -> [{ad,name}]
const countiesOfProv = {};
for (const u of Object.values(C.byAdcode)) {
  (countiesOf[u.city] ||= []).push({ ad: String(u.adcode), name: u.name });
  (countiesOfProv[u.prov] ||= []).push({ ad: String(u.adcode), name: u.name, city: String(u.city) });
}
// 统计表里的简称 → DataV adcode（只收录一一对应的简称；撤并的区县见 sources/census.md 缺口）
const ALIAS = { 杜蒙自治县: '230624', 杜尔伯特县: '230624', 济源示范区: '419001', 横县: '450127' };
const MUNI = new Set(['110000', '120000', '310000', '500000']);
const ZONE = /(开发区|园区|新区|示范区|风景|景区|管理区|高新|新城|保税|试验区|产业园|林场|农场|矿区$|管委会|工矿区|经济区|实验区|合作区)/;

function provOfShort(short) {
  short = nn(short);
  for (const [ad, name] of Object.entries(PROVS)) if (name.startsWith(short) || short.startsWith(name)) return ad;
  for (const [ad, name] of Object.entries(PROVS)) if (short.length >= 2 && name.slice(0, 2) === short.slice(0, 2)) return ad;
  return null;
}
const stripSuffix = (s) => s.replace(/(特别行政区|自治区|自治州|自治县|自治旗|地区|林区|市|盟|州|县|区|旗)$/, '');
function matchIn(list, name, { allowPrefix = true } = {}) {
  if (!list) return null;
  name = nn(name);
  let hit = list.filter((x) => x.name === name);
  if (hit.length === 1) return hit[0];
  if (ZONE.test(name)) return null;
  hit = list.filter((x) => name.length >= 2 && (x.name.startsWith(name) || name.startsWith(x.name)));
  if (hit.length === 1) return hit[0];
  const s = stripSuffix(name);
  hit = list.filter((x) => stripSuffix(x.name) === s);
  if (hit.length === 1) return hit[0];
  if (allowPrefix && s.length >= 2) {
    hit = list.filter((x) => x.name.slice(0, 2) === s.slice(0, 2));
    if (hit.length === 1) return hit[0];
  }
  return null;
}

// ---------------------------------------------------------------- xls 读取
function readRows(file) {
  const wb = XLSX.readFile(file);
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
}
function splitTable(rows) {
  const data = [];
  let first = -1;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const raw = String(r[0] ?? '');
    const name = nn(raw);
    if (!name) continue;
    if (name === '男' || name === '女') { if (data.length) break; else continue; }
    if (num(r[1]) == null) continue;
    if (first < 0) first = i;
    data.push({ name, indent: /^[\s　]/.test(raw), v: r.map(num) });
  }
  const header = rows.slice(0, Math.max(first, 0)).map((r) => r.map((x) => nn(x)));
  return { header, data };
}
// 在表头中找到包含 key 的那一行，返回 [{label,col}]（合并单元格只在首列有字）
function groupStarts(header, key) {
  const row = header.find((r) => r.some((x) => x === key || x.includes(key)));
  if (!row) return [];
  const out = [];
  row.forEach((x, j) => { if (j >= 1 && x) out.push({ label: x, col: j }); });
  return out;
}

// 区域行 → {level, ad}；维护当前省/市上下文
function makeResolver(provAd) {
  let curCity = null;
  return (row, isFirst) => {
    const name = row.name;
    if (provAd === 'nbs') {
      if (/^(全国|合计|总计)$/.test(name)) return { level: 'nation', ad: '100000' };
      const p = provOfShort(name);
      return p ? { level: 'prov', ad: p } : null;
    }
    if (isFirst || /^(全省|全区|全市|合计|总计)$/.test(name) || (PROVS[provAd] && PROVS[provAd].startsWith(name))) return { level: 'prov', ad: provAd };
    if (MUNI.has(provAd)) {
      const c = matchIn(countiesOf[provAd], name);
      return c ? { level: 'county', ad: c.ad } : null;
    }
    const alias = ALIAS[name];
    if (alias) return { level: C.cities[alias] ? 'city' : 'county', ad: alias };
    const cityList = citiesOf[provAd]?.filter((x) => x.kind !== 'province');
    const asCity = () => { const c = matchIn(cityList, name, { allowPrefix: !row.indent }); if (c) { curCity = c.ad; return { level: 'city', ad: c.ad }; } return null; };
    const asCounty = () => { const k = curCity && matchIn(countiesOf[curCity], name); return k ? { level: 'county', ad: k.ad } : null; };
    // 全省范围内唯一精确同名的县（省直管县级市不缩进等情况）
    const asProvCounty = () => {
      let hit = (countiesOfProv[provAd] || []).filter((x) => x.name === name);
      if (!hit.length && !ZONE.test(name)) hit = (countiesOfProv[provAd] || []).filter((x) => x.name === name + '市' || x.name === name + '县');
      return hit.length === 1 ? { level: 'county', ad: hit[0].ad } : null;
    };
    if (!row.indent) return asCity() || asCounty() || asProvCounty();
    return asCounty() || asCity() || asProvCounty();
  };
}

// ---------------------------------------------------------------- 各表解析 → 指标
const EDU_LEVELS = ['未上过学', '学前教育', '小学', '初中', '高中', '大学专科', '大学本科', '硕士研究生', '博士研究生'];
function eduCounts(t) {
  const gs = groupStarts(t.header, '小学');
  const col = {};
  for (const lv of EDU_LEVELS) { const g = gs.find((x) => x.label === lv); if (g) col[lv] = g.col; }
  return (r) => {
    const o = { tot: r.v[1] };
    for (const lv of EDU_LEVELS) o[lv] = col[lv] != null ? r.v[col[lv]] : null;
    o.college = (o['大学专科'] || 0) + (o['大学本科'] || 0) + (o['硕士研究生'] || 0) + (o['博士研究生'] || 0);
    return o;
  };
}
const SECTIONS = [
  ['A', '农林牧渔业'], ['B', '采矿业'], ['C', '制造业'], ['D', '电力热力燃气及水'], ['E', '建筑业'], ['F', '批发和零售业'],
  ['G', '交通运输仓储邮政'], ['H', '住宿和餐饮业'], ['I', '信息传输软件和信息技术服务'], ['J', '金融业'], ['K', '房地产业'],
  ['L', '租赁和商务服务业'], ['M', '科学研究和技术服务业'], ['N', '水利环境和公共设施管理'], ['O', '居民服务修理和其他服务'],
  ['P', '教育'], ['Q', '卫生和社会工作'], ['R', '文化体育和娱乐业'], ['S', '公共管理社会保障和社会组织'], ['T', '国际组织'],
];
const SUBIND = {
  software: '软件和信息技术服务业', internet: '互联网和相关服务', rnd: '研究和试验发展', electronics: '计算机、通信和其他电子设备制造业',
  auto: '汽车制造业', transportEquip: '铁路、船舶、航空航天和其他运输设备制造业', textile: '纺织业', apparel: '纺织服装、服饰业',
  coal: '煤炭开采和洗选业', oilgas: '石油和天然气开采业', chemicals: '化学原料和化学制品制造业', pharma: '医药制造业',
  steel: '黑色金属冶炼和压延加工业', electrical: '电气机械和器材制造业', banking: '货币金融服务', capitalMkt: '资本市场服务',
  railway: '铁路运输业', water: '水上运输业', air: '航空运输业', culture: '文化艺术业',
};
function indParser(t) {
  // 门类小计列：多数年鉴写"小计"，上海年鉴把门类 I 的小计写成"合计"（第 1 列的总合计除外）。
  // 必须恰好 20 个门类起点，否则拒绝解析（防止门类整体错位）。
  const isSub = (x, j) => j >= 2 && (x === '小计' || x === '合计');
  const sub = t.header.find((r) => r.filter((x, j) => isSub(x, j)).length >= 15);
  if (!sub) return null;
  const starts = []; sub.forEach((x, j) => { if (isSub(x, j)) starts.push(j); });
  if (starts.length !== SECTIONS.length) { log.notes.push(`ind: 门类小计列数 ${starts.length} ≠ 20，拒绝解析`); return null; }
  const subCol = {};
  for (const [k, lab] of Object.entries(SUBIND)) { const j = sub.findIndex((x) => x === lab.replace(/\s/g, '')); if (j >= 0) subCol[k] = j; }
  return (r) => {
    const tot = r.v[1];
    if (!tot) return null;
    const o = { tot };
    SECTIONS.forEach(([code], i) => { o[code] = starts[i] != null ? r.v[starts[i]] : null; });
    for (const [k, j] of Object.entries(subCol)) o['sub_' + k] = r.v[j];
    return o;
  };
}
const OCC_MAJOR = [
  ['mgr', '负责人'], ['pro', '专业技术人员'], ['clerk', '办事人员和有关人员'], ['service', '社会生产服务和生活服务人员'],
  ['farm', '农、林、牧、渔业生产及辅助人员'], ['prod', '生产制造及有关人员'], ['other', '不便分类'],
];
const OCC_SUB = {
  scientist: '科学研究人员', engineerPro: '工程技术人员', agriTech: '农业技术人员', health: '卫生专业技术人员', finance: '经济和金融专业人员',
  legal: '法律、社会和宗教专业人员', teacher: '教学人员', artist: '文学艺术、体育专业人员', media: '新闻出版、文化专业人员',
  itService: '信息传输、软件和信息技术服务人员', retail: '批发与零售服务人员', hospitality: '住宿和餐饮服务人员', transportSvc: '交通运输、仓储和邮政业服务人员',
  construction: '建筑施工人员', miner: '采矿人员', autoMaker: '汽车制造人员', electronicsMaker: '计算机、通信和其他电子设备制造人员',
  textileWorker: '纺织、针织、印染人员', apparelWorker: '纺织品、服装和皮革、毛皮制品加工制作人员', driver: '运输设备和通用工程机械操作人员及有关人员',
  farmer: '农业生产人员', herder: '畜牧业生产人员', fisher: '渔业生产人员', forester: '林业生产人员',
};
function occParser(t) {
  const grpRow = t.header.find((r) => r.some((x) => x.includes('专业技术人员')));
  const sub = t.header.find((r) => r.filter((x) => x === '小计').length >= 5);
  if (!grpRow || !sub) return null;
  const col = {};
  for (const [k, key] of OCC_MAJOR) { const j = grpRow.findIndex((x, jj) => jj >= 1 && x.includes(key)); if (j >= 0) col[k] = j; }
  const subCol = {};
  for (const [k, lab] of Object.entries(OCC_SUB)) { const j = sub.findIndex((x) => x === lab); if (j >= 0) subCol[k] = j; }
  return (r) => {
    const tot = r.v[1];
    if (!tot) return null;
    const o = { tot };
    for (const [k] of OCC_MAJOR) o[k] = col[k] != null ? r.v[col[k]] : null;
    for (const [k, j] of Object.entries(subCol)) o['sub_' + k] = r.v[j];
    return o;
  };
}

// ---------------------------------------------------------------- 民族名
const ETHNIC = ['汉族', '蒙古族', '回族', '藏族', '维吾尔族', '苗族', '彝族', '壮族', '布依族', '朝鲜族', '满族', '侗族', '瑶族', '白族', '土家族', '哈尼族', '哈萨克族', '傣族', '黎族', '傈僳族', '佤族', '畲族', '高山族', '拉祜族', '水族', '东乡族', '纳西族', '景颇族', '柯尔克孜族', '土族', '达斡尔族', '仫佬族', '羌族', '布朗族', '撒拉族', '毛南族', '仡佬族', '锡伯族', '阿昌族', '普米族', '塔吉克族', '怒族', '乌孜别克族', '俄罗斯族', '鄂温克族', '德昂族', '保安族', '裕固族', '京族', '塔塔尔族', '独龙族', '鄂伦春族', '赫哲族', '门巴族', '珞巴族', '基诺族'];
const NO_ZU = ['蒙古', '哈萨克', '柯尔克孜', '塔吉克', '锡伯', '鄂伦春', '维吾尔', '达斡尔', '鄂温克', '乌孜别克', '俄罗斯', '塔塔尔'];
// 从"XX族YY族自治县"名称中提取民族（按名称出现顺序）
function ethnicFromName(name) {
  const i = name.lastIndexOf('自治');
  if (i < 0) return [];
  let seg = name.slice(0, i);
  const found = [];
  const pats = [];
  for (const e of ETHNIC) pats.push([e, e]);
  for (const b of NO_ZU) pats.push([b, b + '族']);
  pats.sort((a, b) => b[0].length - a[0].length);
  for (const [p, e] of pats) {
    let k;
    while ((k = seg.indexOf(p)) >= 0) {
      if (p === e || !seg.startsWith(p + '族', k)) found.push([k, e]);
      seg = seg.slice(0, k) + '＊'.repeat(p.length) + seg.slice(k + p.length);
    }
  }
  // 自治区名称特例：西藏自治区 → 藏族
  if (!found.length && /西藏/.test(name)) found.push([0, '藏族']);
  return found.sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((e, j, a) => a.indexOf(e) === j);
}

// ---------------------------------------------------------------- 汇总容器
const U = { prov: {}, city: {}, county: {} };
const SRC = { prov: {}, city: {}, county: {} }; // 指标组 → 来源 key
function put(level, ad, group, obj, srcKey) {
  if (level === 'nation') level = 'nation';
  const tgt = level === 'nation' ? (U.nation ||= {}) : (U[level][ad] ||= {});
  Object.assign(tgt, obj);
  if (level !== 'nation') ((SRC[level][ad] ||= {})[group] = srcKey);
}
const SOURCES = [];
const srcIndex = {};
function addSource(key, s) { if (srcIndex[key] == null) { srcIndex[key] = SOURCES.length; SOURCES.push(s); } return key; }

const share = (a, b) => (a == null || !b ? null : a / b);

function processYearbook(key) {
  const yb = YEARBOOKS[key];
  const dir = path.join(RAW, key === 'nbs' ? 'nbs' : 'prov/' + key);
  if (!fs.existsSync(dir)) return false;
  const file = (k) => { const f = path.join(dir, k + '.xls'); return fs.existsSync(f) ? f : null; };
  if (!file('edu') && !file('eth')) return false;
  let srcUrl = yb.base;
  const anySrc = ['edu', 'eth', 'hh'].map((k) => path.join(dir, k + '.xls.src')).find((f) => fs.existsSync(f));
  const viaWayback = anySrc && /web\.archive\.org/.test(fs.readFileSync(anySrc, 'utf8'));
  const sk = addSource('yb-' + key, {
    name: yb.name + (key === 'nbs' ? '（网络版，省级）' : '（网络版，"各地区"表）'), publisher: key === 'nbs' ? '国家统计局 / 国务院第七次全国人口普查领导小组办公室' : (PROVS[key] || '') + '统计局',
    url: srcUrl + (yb.index || 'left.htm'), license: '政府公开数据（引用注明出处）', retrieved: TODAY, year: '2020',
    note: viaWayback ? '部分文件经 Internet Archive Wayback Machine 快照获取（源站对境外访问超时/拦截）' : undefined,
  });
  const provAd = key;
  let nRows = 0;
  const each = (k, fn) => {
    const f = file(k); if (!f) return;
    const t = splitTable(readRows(f));
    const resolve = makeResolver(provAd);
    const parse = fn(t);
    if (!parse) { log.notes.push(`${key}/${k}: 表头无法解析`); return; }
    const seen = new Set();
    t.data.forEach((r, i) => {
      // 河北等年鉴的"石家庄市①/保定市①"行是不含省直管县（辛集、定州，及雄安三县）的口径；
      // DataV 把这些县归入地级市，故保留不带标记的全口径行，跳过带圈号的行。
      const mark = /[①-⑩]$/.test(r.name);
      if (mark && seen.has(r.name.replace(/[①-⑩]+$/, ''))) { (log.skippedMarked ||= []).push(key + '/' + k + ':' + r.name); return; }
      seen.add(r.name);
      if (mark) r = { ...r, name: r.name.replace(/[①-⑩]+$/, '') };
      const u = resolve(r, i === 0);
      if (!u) { if (!/^(男|女)$/.test(r.name)) (log.unmatched[key + '/' + k] ||= []).push(r.name); return; }
      // 省级行以国家统计局年鉴为准，省级年鉴首行只做一致性核对
      if (key !== 'nbs' && u.level === 'prov' && SRC.prov[u.ad]?.[k] === 'yb-nbs') { const o = parse(r); const f = o && (o.__flat || o); const nb = U.prov[u.ad]; const pick = (x) => x && (x.pop ?? Object.values(x).find((v) => v && typeof v === 'object' && v.tot)?.tot);
        const a = pick(f), b = pick(nb && Object.fromEntries(Object.keys(f || {}).map((kk) => [kk, nb[kk]])));
        (log.provCheck ||= []).push(`${key}/${k}: 省年鉴 ${a} vs NBS ${b}${a && b && Math.abs(a / b - 1) > 0.001 ? ' 不一致' : ''}`); return; }
      const o = parse(r);
      if (o) { put(u.level, u.ad, k, o.__flat ? o.__flat : o, sk); nRows++; }
    });
  };
  // 1-1 户数、人口、性别比、户规模
  each('hh', (t) => (r) => {
    const pop = r.v[4], m = r.v[5], f = r.v[6];
    if (!pop || m == null || f == null || Math.abs(m + f - pop) > 2) return null;
    return { __flat: { pop, households: r.v[1], famHouseholds: r.v[2], sexRatio: f ? (m / f) * 100 : null, avgHHSize: r.v[16] ?? (r.v[8] && r.v[2] ? r.v[8] / r.v[2] : null), collectiveShare: share(r.v[12], pop) } };
  });
  // 1-6 受教育程度（3岁及以上）
  each('edu', (t) => { const p = eduCounts(t); return (r) => { const e = p(r); return { __flat: { _edu: e } }; }; });
  each('edu15', (t) => { const p = eduCounts(t); return (r) => { const e = p(r); return { __flat: { _edu15: e } }; }; });
  each('edu25', (t) => { const p = eduCounts(t); return (r) => { const e = p(r); return { __flat: { _edu25: e } }; }; });
  each('illit', (t) => (r) => ({ __flat: { _illit: { pop15: r.v[1], illit: r.v[4] } } }));
  // 1-8 家庭户规模
  each('hhsize', (t) => { const gs = groupStarts(t.header, '一人户'); const one = gs.find((g) => g.label === '一人户'); return (r) => ({ __flat: { oneHHShare: one ? share(r.v[one.col], r.v[1]) : null } }); });
  // 1-4 民族
  each('eth', (t) => {
    const gs = groupStarts(t.header, '汉族').filter((g) => ETHNIC.includes(g.label) || g.label === '未定族称人口' || g.label === '入籍');
    return (r) => {
      const tot = r.v[1]; if (!tot) return null;
      const by = {};
      for (const g of gs) if (ETHNIC.includes(g.label)) by[g.label] = r.v[g.col] || 0;
      return { __flat: { _eth: { tot, by } } };
    };
  });
  // 长表：行业、职业（10% 抽样的就业人口）
  each('ind', (t) => { const p = indParser(t); return p && ((r) => { const o = p(r); return o && { __flat: { _ind: o } }; }); });
  each('occ', (t) => { const p = occParser(t); return p && ((r) => { const o = p(r); return o && { __flat: { _occ: o } }; }); });
  console.log('yearbook', key, 'rows', nRows);
  return true;
}

// 公报：表 "各地区每10万人口中拥有的各类受教育程度人数" + "15岁及以上人口平均受教育年限"
// HTML 与 PDF 都先转成文本行，再按"地区名 + 数字"解析（列序固定：大学、高中、初中、小学）。
function decodeHtml(file) {
  let b = fs.readFileSync(file);
  if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
  let s = b.toString('utf8');
  if (/charset=["']?gb/i.test(s.slice(0, 3000)) || (s.match(/�/g) || []).length > 20) s = iconv.decode(b, 'gbk');
  return s;
}
function htmlLines(html) {
  const $ = cheerio.load(html);
  $('script,style').remove();
  // 表格每行压成一行文本（单元格内的空格/换行去掉，单元格之间用空格）
  $('tr').each((i, tr) => {
    const line = $(tr).find('td,th').map((k, c) => nn($(c).text())).get().join(' ');
    $(tr).replaceWith($('<div></div>').text(line));
  });
  $('br,p,tr,div,li,h1,h2,h3,table').each((i, e) => { $(e).append('\n'); });
  return $('body').text().split('\n').map((x) => x.replace(/[\u00a0\u2002\u3000]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
}
const NUMTOK = /^-?\d+(\.\d+)?$/;
function parseLines(lines) {
  // 返回 [{name, nums:[...], mode}]；mode: edu | yrs
  const out = [];
  let mode = null, pendingNums = null, hdr = '', lastData = false, order = null;
  // 根据表头文字确定列序（不同省份列序不同，如浙江是 小学/初中/高中/大专及以上/2020年平均年限）
  const KEYS = [['college', /大学|大专/], ['senior', /高中/], ['junior', /初中/], ['primary', /小学/], ['y2020', /2020/]];
  const orderOf = (h) => {
    const pos = KEYS.map(([k, re]) => { const m = h.search(re); return [k, m]; }).filter((x) => x[1] >= 0).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
    return pos;
  };
  const emit = (name, nums) => {
    if (!lastData) { order = orderOf(hdr); }
    lastData = true;
    out.push({ name, nums, mode, order });
  };
  for (const line of lines) {
    if (/每\s*10\s*万人口中拥有|每\s*万人口中拥有|每万人中拥有的各类|每十万人中各类受教育程度|分地区受教育程度人口/.test(line) && /表/.test(line)) { mode = 'edu'; hdr = ''; lastData = false; continue; }
    if (/平均受教育年限/.test(line) && /表/.test(line)) { mode = /[^1]3周?岁/.test(line) ? 'yrs3p' : 'yrs'; hdr = ''; lastData = false; continue; }
    if (/^(三|四|五|六|七)、|^（[三四五六七]）|^注释|^注：|^备注|文盲人口/.test(line)) { mode = null; continue; }
    if (!mode) continue;
    const toks = line.split(' ');
    let k = toks.length;
    while (k > 0 && NUMTOK.test(toks[k - 1])) k--;
    const name = nn(toks.slice(0, k).join('')).replace(/^[＃#*※]+/, '');
    const nums = toks.slice(k).map(Number);
    if (!nums.length && !pendingNums) { if (lastData) { hdr = ''; lastData = false; } hdr += ' ' + line; continue; }
    if (!name && nums.length) { pendingNums = nums; continue; }
    if (name && !nums.length && pendingNums) { emit(name, pendingNums); pendingNums = null; continue; }
    if (!name || !nums.length || name.length > 14 || /单位|地区|大学|年$/.test(name)) continue;
    emit(name, nums);
  }
  return out;
}
async function processBulletin(provAd, b) {
  const f = path.join(RAW, 'gb', provAd + '.' + b.type);
  if (!fs.existsSync(f)) return false;
  let lines, text;
  if (b.type === 'pdf') { if (fs.readFileSync(f).slice(0, 4).toString() !== '%PDF') return false; lines = await pdfLines(f); }
  else { const html = decodeHtml(f); if (/云防护|知道创宇|拒绝执行|\$_ts|403 Forbidden/.test(html.slice(0, 5000))) return false; lines = htmlLines(html); }
  text = lines.join('\n');
  const srcF = f + '.src';
  const via = fs.existsSync(srcF) ? fs.readFileSync(srcF, 'utf8').trim() : b.url;
  const unitPer = /每\s*万人口中拥有/.test(text) && !/每\s*10\s*万人口中拥有/.test(text) ? 10 : 1; // 青海用"每万人"
  const resolve = makeResolver(String(provAd));
  let n = 0, sk = null;
  for (const r of parseLines(lines)) {
    if (r.mode === 'edu' && r.nums.length < 4) continue;
    const u = resolve({ name: r.name, indent: false }, false);
    if (!u) { (log.unmatched['gb-' + provAd + '-' + r.mode] ||= []).push(r.name); continue; }
    sk ||= addSource('gb-' + provAd, { name: b.name, publisher: (PROVS[provAd] || '') + '统计局', url: b.url, license: '政府公开数据（引用注明出处）', retrieved: TODAY, year: '2020', note: /web\.archive\.org/.test(via) ? '经 Internet Archive Wayback Machine 快照获取：' + via : undefined });
    if (r.mode === 'edu') {
      const ord = r.order && ['college', 'senior', 'junior', 'primary'].every((k) => r.order.includes(k)) ? r.order : ['college', 'senior', 'junior', 'primary'];
      const v = {}; ord.forEach((k, i) => { v[k] = r.nums[i]; });
      put(u.level, u.ad, 'eduRate', { gb_collegePer100k: v.college * unitPer, gb_seniorPer100k: v.senior * unitPer, gb_juniorPer100k: v.junior * unitPer, gb_primaryPer100k: v.primary * unitPer }, sk);
      // 浙江等：同表给出 3 岁及以上平均受教育年限（口径与 15 岁及以上不同，单列）
      if (v.y2020 != null && v.y2020 > 3 && v.y2020 < 16) put(u.level, u.ad, 'eduYears', { gb_avgYears3p: v.y2020 }, sk);
    } else {
      if (r.nums[0] < 3 || r.nums[0] > 16) continue;
      put(u.level, u.ad, 'eduYears', r.mode === 'yrs3p' ? { gb_avgYears3p: r.nums[0] } : { gb_avgYears15: r.nums[0] }, sk);
    }
    n++;
  }
  console.log('bulletin', provAd, 'rows', n);
  return n > 0;
}

// ---------------------------------------------------------------- 运行
processYearbook('nbs');
for (const k of Object.keys(YEARBOOKS)) if (k !== 'nbs') processYearbook(k);
for (const [p, b] of Object.entries(BULLETINS)) await processBulletin(p, b);

// ---------------------------------------------------------------- 派生指标
const NAT = U.nation || {};
function derive(o, tag = '') {
  const pop = o.pop ?? o._eth?.tot ?? null;
  // 一致性核对：3 岁及以上人口 / 常住人口 应在 [0.9, 1.0]（河北年鉴 1-6 表 安国/高碑店/定州 行标签错位，靠此剔除）
  for (const [kk, lo] of [['_edu', 0.9], ['_edu15', 0.6], ['_edu25', 0.3], ['_illit', 0.6]]) {
    const e = o[kk]; if (!e || !pop) continue;
    const t = kk === '_illit' ? e.pop15 : e.tot, r = t / pop;
    if (!(r >= lo && r <= 1.0005)) { log.dropped.push(`${tag} ${kk}: ${t}/${pop}=${r.toFixed(3)} 超出 [${lo},1] → 丢弃，回退公报/上级`); delete o[kk]; }
  }
  // 年鉴原始计数优先；没有年鉴的单位用公报发布的比率
  if (!o._edu) for (const k of ['collegePer100k', 'seniorPer100k', 'juniorPer100k', 'primaryPer100k']) if (o['gb_' + k] != null) o[k] = o['gb_' + k];
  if (!o._edu15 && o.gb_avgYears15 != null) o.avgYears15 = o.gb_avgYears15;
  if (o._edu) {
    const e = o._edu, denom = pop || e.tot;
    o.collegePer100k = e.college / denom * 1e5;
    o.seniorPer100k = e['高中'] / denom * 1e5;
    o.juniorPer100k = e['初中'] / denom * 1e5;
    o.primaryPer100k = e['小学'] / denom * 1e5;
    o.bachelorPlusPer100k = ((e['大学本科'] || 0) + (e['硕士研究生'] || 0) + (e['博士研究生'] || 0)) / denom * 1e5;
    o.postgradPer100k = ((e['硕士研究生'] || 0) + (e['博士研究生'] || 0)) / denom * 1e5;
    o.noSchoolShare3p = e['未上过学'] / e.tot;
  }
  if (o._edu15) {
    const e = o._edu15;
    o.avgYears15 = (6 * e['小学'] + 9 * e['初中'] + 12 * e['高中'] + 16 * e.college) / e.tot;
  }
  if (o._edu25) { const e = o._edu25; o.bachelorPlusShare25 = ((e['大学本科'] || 0) + (e['硕士研究生'] || 0) + (e['博士研究生'] || 0)) / e.tot; o.collegeShare25 = e.college / e.tot; }
  if (o._illit && o._illit.pop15) { o.illiteracyRate15 = o._illit.illit / o._illit.pop15; if (pop) o.illiteracyRate = o._illit.illit / pop; }
  if (o._eth) {
    const { tot, by } = o._eth;
    o.hanShare = (by['汉族'] || 0) / tot;
    o.minorityShare = 1 - o.hanShare;
    const mins = Object.entries(by).filter(([e]) => e !== '汉族').sort((a, b) => b[1] - a[1]);
    o.topMinority = mins[0] && mins[0][1] > 0 ? mins[0][0] : null;
    o.topMinorityShare = mins[0] ? mins[0][1] / tot : null;
    o.top3Ethnic = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3).filter((x) => x[1] > 0).map(([e, v]) => `${e} ${(v / tot * 100).toFixed(v / tot < 0.01 ? 2 : 1)}%`).join('；');
    o.ethnicGroups = Object.values(by).filter((v) => v >= 100).length;
    // 少数民族多样性（Simpson 指数，只看少数民族内部）
    const ms = mins.reduce((s, x) => s + x[1], 0);
    o.minorityDiversity = ms > 0 ? 1 - mins.reduce((s, x) => s + (x[1] / ms) ** 2, 0) : null;
    o._ethBy = by;
  }
  if (o._ind) {
    const d = o._ind, t = d.tot;
    for (const [c] of SECTIONS) o['ind' + c] = share(d[c], t);
    const sum = SECTIONS.reduce((s, [c]) => s + (d[c] || 0), 0) / t;
    if (Math.abs(sum - 1) > 0.005) log.dropped.push(`${tag} _ind: 20 门类合计/总计=${sum.toFixed(4)}`);
    o.primaryShare = share(d.A, t);
    o.secondaryShare = share((d.B || 0) + (d.C || 0) + (d.D || 0) + (d.E || 0), t);
    o.tertiaryShare = o.primaryShare != null ? 1 - o.primaryShare - o.secondaryShare : null;
    for (const k of Object.keys(SUBIND)) if (d['sub_' + k] != null) o['ind_' + k] = d['sub_' + k] / t;
    o.empSample = t;
  }
  if (o._occ) {
    const d = o._occ, t = d.tot;
    for (const [k] of OCC_MAJOR) o['occ_' + k] = share(d[k], t);
    for (const k of Object.keys(OCC_SUB)) if (d['sub_' + k] != null) o['occ_' + k] = d['sub_' + k] / t;
    // 《文明》市民（专家）
    const g = (k) => d['sub_' + k] || 0;
    o.cit_scientist = (g('scientist') + g('engineerPro') + g('itService')) / t;          // 科学家：科研 + 工程技术 + IT 服务
    o.cit_engineer = (d.prod || 0) / t;                                                    // 工程师/工人：生产制造
    o.cit_farmer = (d.farm || 0) / t;                                                      // 农民
    o.cit_merchant = ((d.service || 0) - g('itService')) / t;                              // 商人：生产生活服务（不含 IT）
    o.cit_artist = (g('artist') + g('media') + g('teacher')) / t;                          // 文化：文艺、新闻出版、教师
    o.cit_doctor = g('health') / t;                                                        // 医生
    o.cit_admin = ((d.mgr || 0) + (d.clerk || 0)) / t;                                     // 官员：负责人 + 办事人员
    o.cit_otherPro = ((d.pro || 0) - g('scientist') - g('engineerPro') - g('artist') - g('media') - g('teacher') - g('health')) / t; // 其余专业技术
    o.occSample = t;
    o.sciOneIn = o.cit_scientist > 0 ? 1 / o.cit_scientist : null;                         // 每 N 名就业者中有 1 名科研/工程/IT 人员
  }
  return o;
}
derive(NAT, 'nation');
for (const lv of ['prov', 'city', 'county']) for (const [ad, o] of Object.entries(U[lv])) derive(o, lv + ':' + ad + (C.byAdcode[ad]?.name || C.cities[ad]?.name || PROVS[ad] || ''));
// 直辖市：地级表用省 adcode（SCHEMA 约定）
for (const m of MUNI) if (U.prov[m]) { U.city[m] = { ...U.prov[m], ...(U.city[m] || {}) }; SRC.city[m] = { ...(SRC.prov[m] || {}), ...(SRC.city[m] || {}) }; }

// 民族自治地方
const autonomous = [];
for (const u of Object.values(C.byAdcode)) if (/自治/.test(u.name) && !/直辖$/.test(u.name)) autonomous.push({ ad: String(u.adcode), name: u.name, level: 'county', groups: ethnicFromName(u.name), prov: u.provName, city: u.cityName });
for (const [ad, c] of Object.entries(C.cities)) if (/自治州/.test(c.name) || (c.kind === 'direct-county' && /自治/.test(c.name))) { if (c.kind !== 'direct-county') autonomous.push({ ad: String(ad), name: c.name, level: 'city', groups: ethnicFromName(c.name), prov: c.provName }); }
for (const [ad, name] of Object.entries(PROVS)) if (/自治区/.test(name)) autonomous.push({ ad: String(ad), name, level: 'prov', groups: ethnicFromName(name) });

// ---------------------------------------------------------------- 落到 hex
const N = grid.hexes.length;
function finest(h, key) {
  const c = U.county[h.county]?.[key];
  if (c != null && Number.isFinite(c)) return [c, 3];
  // 直辖市的"地市"行只是省级行的拷贝，跳过以免把省级数值报成地市分辨率
  const ci = MUNI.has(String(h.city)) ? null : U.city[h.city]?.[key];
  if (ci != null && Number.isFinite(ci)) return [ci, 2];
  const p = U.prov[h.prov]?.[key];
  if (p != null && Number.isFinite(p)) return [p, 1];
  return [null, 0];
}
function hexField(key, digits = 3) {
  const vals = new Array(N).fill(null), res = new Array(N).fill(0);
  grid.hexes.forEach((h, i) => { if (!h.land) return; const [v, r] = finest(h, key); vals[i] = v; res[i] = r; });
  return { vals: roundArr(vals, digits), res };
}
const autoLevel = new Array(N).fill(0), autoEth = new Array(N).fill(null);
const ETH_IDX = Object.fromEntries(ETHNIC.map((e, i) => [e, i]));
const autoByAd = Object.fromEntries(autonomous.map((a) => [a.ad, a]));
grid.hexes.forEach((h, i) => {
  if (!h.land) return;
  const a = autoByAd[h.county] || autoByAd[h.city] || autoByAd[h.prov];
  if (a) { autoLevel[i] = a.level === 'county' ? 1 : a.level === 'city' ? 2 : 3; autoEth[i] = a.groups.length ? ETH_IDX[a.groups[0]] : null; }
});
const topMinIdx = (() => {
  const vals = new Array(N).fill(null);
  grid.hexes.forEach((h, i) => {
    if (!h.land) return;
    const o = U.county[h.county]?.topMinority ? U.county[h.county] : U.city[h.city]?.topMinority ? U.city[h.city] : U.prov[h.prov];
    if (o?.topMinority) vals[i] = ETH_IDX[o.topMinority];
  });
  return vals;
})();

let popHex = null;
try { popHex = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/layers/population.json'), 'utf8')).hex.pop.values; } catch { log.notes.push('population.json 不可用，未生成 hex 人数类字段'); }

const HEX_SPEC = [
  ['collegePer100k', '大学文化程度（每10万人）', '人/10万人', '大专及以上（含在校生），常住人口口径'],
  ['avgYears15', '15岁及以上平均受教育年限', '年', '小学6/初中9/高中12/大专及以上16 年折算'],
  ['bachelorPlusShare25', '25岁及以上本科及以上占比', '比例', '本科+硕士+博士 / 25岁及以上人口'],
  ['illiteracyRate', '文盲率', '比例', '15岁及以上不识字人口 / 常住人口（与公报口径一致）'],
  ['minorityShare', '少数民族人口占比', '比例', '1 − 汉族人口/常住人口'],
  ['sexRatio', '性别比', '女=100', '常住人口'],
  ['avgHHSize', '平均家庭户规模', '人/户', ''],
  ['oneHHShare', '一人户占家庭户比例', '比例', ''],
  ['primaryShare', '第一产业就业占比', '比例', '长表 10% 抽样就业人口：农林牧渔业'],
  ['secondaryShare', '第二产业就业占比', '比例', '采矿、制造、电热燃水、建筑'],
  ['tertiaryShare', '第三产业就业占比', '比例', ''],
  ['indI', '信息传输软件和信息技术服务业就业占比', '比例', '行业门类 I'],
  ['indC', '制造业就业占比', '比例', '行业门类 C'],
  ['cit_scientist', '市民·科学家（科研+工程技术+IT服务人员）', '比例', '职业：科学研究人员+工程技术人员+信息传输软件和信息技术服务人员 / 就业人口'],
  ['cit_engineer', '市民·工人（生产制造及有关人员）', '比例', '职业大类 6'],
  ['cit_farmer', '市民·农民（农林牧渔生产及辅助人员）', '比例', '职业大类 5'],
  ['cit_merchant', '市民·商人（社会生产服务和生活服务人员，不含IT）', '比例', '职业大类 4 − IT 服务人员'],
  ['cit_artist', '市民·文化（文艺体育、新闻出版、教学人员）', '比例', ''],
  ['cit_doctor', '市民·医生（卫生专业技术人员）', '比例', ''],
  ['cit_admin', '市民·官员（负责人+办事人员）', '比例', '职业大类 1+3'],
];
const hex = {};
const resOf = {};
for (const [k, label, unit, desc] of HEX_SPEC) {
  const { vals, res } = hexField(k);
  if (vals.every((v) => v == null)) continue;
  hex[k] = { label, unit, desc, values: vals };
  resOf[k] = res;
}
// 分辨率字段（每组一个代表）
const RES_GROUPS = { eduRes: 'collegePer100k', ethRes: 'minorityShare', occRes: 'cit_scientist', hhRes: 'avgHHSize' };
for (const [rk, k] of Object.entries(RES_GROUPS)) if (resOf[k]) hex[rk] = { label: '数据分辨率（' + hex[k].label + '）', unit: '3=县区 2=地市 1=省', desc: '该 hex 数值来自哪一级行政单位', values: resOf[k] };
hex.topMinorityIdx = { label: '最大少数民族', unit: '民族序号', desc: '取最细一级可得单位中人数最多的少数民族；序号见 civ.ethnicList', values: topMinIdx };
hex.autonomousLevel = { label: '民族自治地方', unit: '0 无 1 自治县/旗 2 自治州 3 自治区', desc: '按 DataV 行政区名称判定（取最细一级）', values: autoLevel };
hex.autonomousEthnicIdx = { label: '自治民族（名称中第一个）', unit: '民族序号', desc: '序号见 civ.ethnicList', values: autoEth };
if (popHex) {
  const coll = hex.collegePer100k.values.map((v, i) => (v == null || popHex[i] == null ? null : v / 1e5 * popHex[i]));
  hex.collegePop = { label: '大学文化程度人口（估算）', unit: '人', desc: 'collegePer100k × population.hex.pop（同一单位内假设均匀）', values: roundArr(coll, 3) };
  const minPop = hex.minorityShare.values.map((v, i) => (v == null || popHex[i] == null ? null : v * popHex[i]));
  hex.minorityPop = { label: '少数民族人口（估算）', unit: '人', desc: 'minorityShare × population.hex.pop', values: roundArr(minPop, 3) };
}

// ---------------------------------------------------------------- 表格列
const COLS = [
  ['pop', '常住人口（普查）', '人', 0], ['households', '户数', '户', 0], ['sexRatio', '性别比', '女=100', 4], ['avgHHSize', '平均家庭户规模', '人/户', 3],
  ['oneHHShare', '一人户比例', '比例', 3], ['collectiveShare', '集体户人口比例', '比例', 3],
  ['collegePer100k', '大学文化程度（每10万人）', '人/10万人', 0], ['seniorPer100k', '高中文化程度（每10万人）', '人/10万人', 0],
  ['juniorPer100k', '初中文化程度（每10万人）', '人/10万人', 0], ['primaryPer100k', '小学文化程度（每10万人）', '人/10万人', 0],
  ['bachelorPlusPer100k', '本科及以上（每10万人）', '人/10万人', 0], ['postgradPer100k', '研究生（每10万人）', '人/10万人', 0],
  ['avgYears15', '15岁及以上平均受教育年限', '年', 3], ['gb_avgYears3p', '3岁及以上平均受教育年限（仅浙江等公报口径）', '年', 3], ['bachelorPlusShare25', '25岁及以上本科及以上占比', '比例', 3], ['collegeShare25', '25岁及以上大专及以上占比', '比例', 3],
  ['illiteracyRate', '文盲率（15岁及以上不识字人口/常住人口，公报口径）', '比例', 3], ['illiteracyRate15', '15岁及以上人口中文盲比重', '比例', 3], ['noSchoolShare3p', '未上过学比例（3岁及以上）', '比例', 3],
  ['hanShare', '汉族占比', '比例', 4], ['minorityShare', '少数民族占比', '比例', 3], ['topMinority', '最大少数民族', '', 's'], ['topMinorityShare', '最大少数民族占比', '比例', 3],
  ['top3Ethnic', '前三民族', '', 's'], ['ethnicGroups', '人数≥100的民族数', '个', 0], ['minorityDiversity', '少数民族多样性（Simpson）', '0–1', 3],
  ['primaryShare', '第一产业就业占比', '比例', 3], ['secondaryShare', '第二产业就业占比', '比例', 3], ['tertiaryShare', '第三产业就业占比', '比例', 3],
  ...SECTIONS.map(([c, n]) => ['ind' + c, '行业' + c + ' ' + n + ' 就业占比', '比例', 3]),
  ...Object.entries(SUBIND).map(([k, n]) => ['ind_' + k, '行业大类：' + n + ' 就业占比', '比例', 3]),
  ...OCC_MAJOR.map(([k, n]) => ['occ_' + k, '职业：' + n + ' 占比', '比例', 3]),
  ...Object.entries(OCC_SUB).map(([k, n]) => ['occ_' + k, '职业中类：' + n + ' 占比', '比例', 3]),
  ['cit_scientist', '市民·科学家', '比例', 3], ['sciOneIn', '每N名就业者有1名科研/工程技术/IT人员', '人', 3], ['cit_engineer', '市民·工人', '比例', 3], ['cit_farmer', '市民·农民', '比例', 3], ['cit_merchant', '市民·商人', '比例', 3],
  ['cit_artist', '市民·文化', '比例', 3], ['cit_doctor', '市民·医生', '比例', 3], ['cit_admin', '市民·官员', '比例', 3], ['cit_otherPro', '市民·其他专业技术', '比例', 3],
  ['empSample', '长表就业人口（10%抽样）', '人', 0], ['occSample', '长表就业人口（职业表）', '人', 0],
];
function tableFor(level) {
  const out = {};
  for (const [k, label, unit, dg] of COLS) {
    const values = {};
    for (const [ad, o] of Object.entries(U[level])) {
      const v = o[k];
      if (v == null || (typeof v === 'number' && !Number.isFinite(v))) continue;
      values[ad] = dg === 's' ? v : dg === 0 ? Math.round(v) : +Number(v).toPrecision(dg);
    }
    if (Object.keys(values).length) out[k] = { label, unit, values };
  }
  // 来源列：每个单位的数据取自哪个来源 key
  const sv = {};
  for (const [ad, g] of Object.entries(SRC[level])) sv[ad] = [...new Set(Object.values(g))].map((k) => srcIndex[k]).join(',');
  out.srcIdx = { label: '数据来源序号（见 sources）', unit: '', values: sv };
  return out;
}
const province = tableFor('prov');
// 省级：56 个民族各自占比
for (const e of ETHNIC) {
  const values = {};
  for (const [ad, o] of Object.entries(U.prov)) if (o._ethBy) values[ad] = +((o._ethBy[e] || 0) / o._eth.tot).toPrecision(3);
  province['eth_' + e] = { label: e + '占比', unit: '比例', values };
}
const city = tableFor('city');
const county = tableFor('county');
// 自治地方表
const autoCounty = { label: '民族自治地方（自治县/旗）', unit: '', values: {} };
const autoGroups = { label: '自治民族', unit: '', values: {} };
for (const a of autonomous) if (a.level === 'county') { autoCounty.values[a.ad] = 1; autoGroups.values[a.ad] = a.groups.join('、'); }
county.autonomous = autoCounty; county.autonomousEthnic = autoGroups;
const autoCity = { label: '自治州', unit: '', values: {} }, autoCityG = { label: '自治民族', unit: '', values: {} };
for (const a of autonomous) if (a.level === 'city') { autoCity.values[a.ad] = 1; autoCityG.values[a.ad] = a.groups.join('、'); }
city.autonomous = autoCity; city.autonomousEthnic = autoCityG;

// ---------------------------------------------------------------- civ 建议
const natO = NAT;
const civ = {
  ethnicList: ETHNIC,
  citizens: {
    desc: '每个城市的"市民"按真实就业人口职业构成（七普长表，10% 抽样）分配：科学家=科学研究+工程技术+IT服务人员；工人=生产制造及有关人员（生产力）；农民=农林牧渔生产人员（食物）；商人=社会生产服务和生活服务人员（金币）；文化=文艺体育+新闻出版+教学人员（文化）；医生=卫生专业技术人员（宜居）；官员=负责人+办事人员（忠诚/治理）。',
    fields: ['cit_scientist', 'cit_engineer', 'cit_farmer', 'cit_merchant', 'cit_artist', 'cit_doctor', 'cit_admin'],
    national: Object.fromEntries(['cit_scientist', 'cit_engineer', 'cit_farmer', 'cit_merchant', 'cit_artist', 'cit_doctor', 'cit_admin'].map((k) => [k, natO[k] != null ? +natO[k].toPrecision(3) : null])),
    example: '用 cit_scientist / 全国值 衡量"科学家密度"：例如某区每 N 名劳动者中有 1 名科研/工程/IT 人员。',
  },
  lenses: {
    education: { field: 'collegePer100k', alt: ['avgYears15', 'bachelorPlusShare25', 'illiteracyRate'], res: 'eduRes' },
    ethnicity: { field: 'minorityShare', alt: ['topMinorityIdx', 'autonomousLevel', 'autonomousEthnicIdx'], res: 'ethRes' },
    workforce: { field: 'cit_scientist', alt: ['cit_engineer', 'cit_farmer', 'cit_merchant', 'primaryShare', 'secondaryShare', 'tertiaryShare'], res: 'occRes' },
    household: { field: 'avgHHSize', alt: ['oneHHShare', 'sexRatio'], res: 'hhRes' },
  },
  science: '科技产出可加 collegePer100k、postgradPer100k、cit_scientist 权重；学院区（Campus）候选：cit_scientist 与 postgradPer100k 双高的区县。',
  culture: '民族多样性（ethnicGroups、minorityDiversity）可作为文化/信仰加成；自治地方可作为"城邦"或特色文明单位候选。',
  districts: '产业特色区：ind_software+ind_internet 高 → 学院/科技园；ind_auto 高 → 汽车城（工业区）；ind_banking+ind_capitalMkt 高 → 商业中心；ind_coal/ind_oilgas 高 → 矿区。',
  national: Object.fromEntries(['collegePer100k', 'avgYears15', 'minorityShare', 'sexRatio', 'avgHHSize', 'primaryShare', 'secondaryShare', 'tertiaryShare', 'illiteracyRate', 'bachelorPlusShare25'].map((k) => [k, natO[k] != null ? +Number(natO[k]).toPrecision(4) : null])),
};

const nCounty = (k) => Object.keys(county[k]?.values || {}).length;
const nCity = (k) => Object.keys(city[k]?.values || {}).length;
const layer = {
  id: 'census',
  title: '七普人口结构（教育·民族·职业·家庭）',
  year: '2020',
  sources: SOURCES,
  resolution: {
    desc: '省级（31 省）全覆盖；县/区级来自能获取网络版普查年鉴的省份；地市级来自各省受教育公报。hex 取最细一级。',
    countyEdu: nCounty('collegePer100k'), countyEth: nCounty('minorityShare'), countyOcc: nCounty('cit_scientist'),
    cityEdu: nCity('collegePer100k'), cityEth: nCity('minorityShare'), cityOcc: nCity('cit_scientist'),
    countyProvinces: [...new Set(Object.keys(U.county).map((ad) => String(C.byAdcode[ad]?.prov)))].map((p) => PROVS[p]),
  },
  hex,
  county,
  city,
  province,
  autonomousAreas: autonomous,
  civ,
};
const file = writeLayer('census', layer);
fs.writeFileSync(path.join(RAW, 'build-log.json'), JSON.stringify(log, null, 1));
console.log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2) + ' MB');
console.log('resolution', JSON.stringify(layer.resolution));
console.log('national', JSON.stringify(civ.national), JSON.stringify(civ.citizens.national));
console.log('unmatched', Object.fromEntries(Object.entries(log.unmatched).map(([k, v]) => [k, v.length + ': ' + v.slice(0, 12).join(',')])));
console.log('notes', log.notes);
console.log('dropped', log.dropped);
console.log('provCheck', (log.provCheck || []).filter((x) => /不一致/.test(x)));
console.log('skippedMarked', log.skippedMarked);
