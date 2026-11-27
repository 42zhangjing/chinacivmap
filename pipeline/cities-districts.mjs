// cities 领域：根据各图层的真实证据，给每个地级单位推导《文明》城区（District）与「城市特色」。
// 读取 data/layers/cities.json（cities.mjs 生成的基础数据）+ 当前已存在的其他图层（science / transport / economy /
// population / census / energy / mining / livelihood / culture / religion / tourism …，不存在就跳过），
// 把结果写回 data/layers/cities.json（points[].props.districts / signature + city 列 + hex 列 + civ.districtRules）。
// 可单独重复运行：node pipeline/cities-districts.mjs
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadGrid, loadCounties, writeLayer } from '../lib/grid.mjs';

const G = loadGrid();
const C = loadCounties();
const LAYERS = path.join(ROOT, 'data/layers');
const cityFile = path.join(LAYERS, 'cities.json');
const L = JSON.parse(fs.readFileSync(cityFile, 'utf8'));

// —— 读取其他图层（存在才用）——
const used = [];
function layer(id) {
  const f = path.join(LAYERS, id + '.json');
  if (!fs.existsSync(f)) return null;
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); used.push(id); return j; } catch { return null; }
}
const ly = {};
for (const id of ['science', 'transport', 'economy', 'population', 'census', 'energy', 'mining', 'livelihood', 'culture', 'religion', 'tourism', 'heritage', 'agriculture', 'hazards']) ly[id] = layer(id);
// 取地级列：cv('science','univCount', code)；列名可给多个候选
function cv(id, keys, code) {
  const l = ly[id];
  if (!l?.city) return null;
  for (const k of [].concat(keys)) {
    const v = l.city[k]?.values?.[code];
    if (v != null && v !== '') return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? +v : v;
  }
  return null;
}
// 从某图层的 points 按地级单位计数（用 hex → grid.city）
function pointCounts(id, filter = () => true) {
  const l = ly[id];
  const out = {};
  if (!l?.points) return out;
  for (const p of l.points) {
    if (!filter(p)) continue;
    const h = p.hex >= 0 ? G.hexes[p.hex] : null;
    const c = h?.city;
    if (c != null) out[String(c)] = (out[String(c)] || 0) + 1;
  }
  return out;
}
// 查找某图层中名字匹配正则的第一个地级列
function findCol(id, re) {
  const l = ly[id];
  if (!l?.city) return null;
  return Object.keys(l.city).find((k) => re.test(k) || re.test(l.city[k].label || '')) || null;
}

// —— 七普行业/职业区位商（census 图层，约 110–124 个地级单位有细分行业）——
const IND_TAGS = {
  ind_auto: ['汽车制造', 'industry'], ind_transportEquip: ['交通运输设备', 'industry'], ind_electronics: ['电子信息制造', 'industry'],
  ind_steel: ['钢铁冶炼', 'industry'], ind_chemicals: ['化工', 'industry'], ind_pharma: ['医药制造', 'industry'], ind_electrical: ['电气机械', 'industry'],
  ind_textile: ['纺织', 'industry'], ind_apparel: ['服装', 'industry'], ind_coal: ['煤炭开采', 'industry'], ind_oilgas: ['石油天然气开采', 'industry'],
  ind_software: ['软件和信息技术服务', 'science'], ind_internet: ['互联网', 'science'], ind_rnd: ['研究和试验发展', 'science'],
  ind_banking: ['货币金融服务', 'commerce'], ind_capitalMkt: ['资本市场服务', 'commerce'], ind_culture: ['文化艺术', 'culture'], ind_air: ['航空运输', 'aerodrome'], ind_water: ['水上运输', 'harbor'], ind_railway: ['铁路运输', 'industry'],
};
const lq = {}; // code -> [{k, label, lq, share}]
if (ly.census?.city) {
  const pop = ly.census.city.pop?.values || {};
  for (const [k, [label, cat]] of Object.entries(IND_TAGS)) {
    const vals = ly.census.city[k]?.values;
    if (!vals) continue;
    let num = 0, den = 0;
    for (const [c, v] of Object.entries(vals)) { const w = +pop[c] || 1; if (v != null) { num += v * w; den += w; } }
    const nat = den ? num / den : 0;
    if (!nat) continue;
    for (const [c, v] of Object.entries(vals)) if (v != null) (lq[c] = lq[c] || []).push({ k, label, cat, lq: v / nat, share: v });
  }
  for (const a of Object.values(lq)) a.sort((x, y) => y.lq - x.lq);
}

// —— 其他图层的点计数（文化 / 宗教 / 旅游图层出来后自动生效）——
const harborPts = pointCounts('transport', (p) => p.kind === 'port' || p.kind === 'harbor');
const airportPts = pointCounts('transport', (p) => p.kind === 'airport');
const univPts = pointCounts('science', (p) => p.kind === 'university');
// 抽水蓄能电站不是河流水坝（多建在沿海/平原城市周边山地），单独计数、不作为水坝证据
const isBigHydro = (p) => p.kind === 'power_plant' && /hydro/i.test(p.props?.fuel || '') && (+p.props?.capacityMW || 0) >= 1000;
const isPumped = (p) => /抽水蓄能|蓄能|pumped/i.test((p.name || '') + ' ' + (p.props?.name || '') + ' ' + (p.props?.type || ''));
const dams = pointCounts('energy', (p) => isBigHydro(p) && !isPumped(p));
const pumped = pointCounts('energy', (p) => isBigHydro(p) && isPumped(p));
// 宗教图层的名录点：佛教名山 / 汉族地区全国重点寺院 / 全国重点道观（按 hex → 地级单位计数，保留名字作证据）
const faithNamed = {};
for (const p of ly.religion?.points || []) {
  if (!['holy_mountain', 'key_temple', 'key_taoist'].includes(p.kind)) continue;
  const c = p.hex >= 0 ? G.hexes[p.hex]?.city : null;
  if (c == null) continue;
  (faithNamed[String(c)] = faithNamed[String(c)] || []).push({ kind: p.kind, name: p.name });
}
// 煤矿点数（energy 图层县级列汇总到地级）
const coalByCity = {};
for (const [k, n] of Object.entries(ly.energy?.county?.coalMines?.values || {})) { const c = C.byAdcode[k]?.city; if (c != null && n) coalByCity[String(c)] = (coalByCity[String(c)] || 0) + n; }
// 分位数阈值（地级值，只在列存在时）
function pct(id, k, f) {
  const vals = Object.values(ly[id]?.city?.[k]?.values || {}).map(Number).filter((x) => !isNaN(x)).sort((a, b) => a - b);
  return vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * f))] : null;
}
const TH = {
  cultureScore: pct('culture', 'cultureScore', 0.8), tourismScore: pct('culture', 'tourismScore', 0.75),
  faithSites: pct('religion', 'sites', 0.9), notableSites: pct('religion', 'notableSites', 0.9),
};

const fmt = (v, d = 0) => (v == null ? '?' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: d }));
const wan = (v) => (v == null ? '?' : (v / 1e4).toFixed(v >= 1e6 ? 0 : 1) + ' 万');
const DNAMES = {
  government: '政府广场', campus: '学院', industrial: '工业区', commercial: '商业中心', harbor: '港口', theater: '剧院广场',
  holy: '圣地', aerodrome: '航空港', dam: '水坝', entertainment: '娱乐区', neighborhood: '社区',
};

const rulesDoc = {
  government: '省会、直辖市或特别行政区（Wikidata P36 / 行政级别）',
  campus: '普通高校 ≥ 10 所，或有双一流高校 / 中科院院属单位，或 R&D 强度 ≥ 3%，或科创板公司 ≥ 5 家，或七普「软件/互联网/研发」就业区位商 ≥ 2，或名片属科技类',
  industrial: '各项加分合计 ≥ 0.5：国家先进制造业集群（每个 0.6）、经开区/高新区 ≥ 2 且第二产业 ≥ 40%（0.5）或有 1 个以上国家级园区（0.3）、第二产业占比 ≥ 45%（0.3）、制造业 A 股 ≥ 30 家（按数量）或 10–29 家（0.3），或工业类名片，或七普某制造/采掘行业区位商 ≥ 3，或煤电装机 ≥ 5 GW、煤矿 ≥ 8 处、重要矿产地 ≥ 5 处',
  commercial: '城市分级前三档（一线/新一线/二线），或世界 500 强总部 ≥ 1，或 A 股 ≥ 50 家，或金融业 A 股 ≥ 3 家，或自贸试验区片区，或商贸类名片，或七普金融就业区位商 ≥ 2',
  harbor: '港口货物吞吐量 ≥ 1000 万吨（transport 图层），或有港口点，或港口类名片',
  theater: '文化图层：有世界遗产或国家历史文化名城，或文化得分进入全国前 20%（证据列出世界遗产、一级博物馆、国保单位、剧院数）；或文化类名片；或七普文化艺术就业区位商 ≥ 2',
  holy: '宗教图层：辖区内有佛教/道教名山、汉族地区全国重点寺院或全国重点道观，或知名宗教场所数进入前 10%，或宗教场所总数进入前 10%；或宗教/圣地类名片',
  aerodrome: '机场旅客吞吐量 ≥ 1000 万人次，或航空类先进制造业集群',
  dam: '单站 ≥ 1 GW 常规水电站（energy 图层点，名称含「抽水蓄能/蓄能」的不计），或水电装机 ≥ 3 GW，或水电类名片',
  entertainment: '文化图层：5A 级景区 ≥ 2 处，或有国家公园，或旅游得分进入全国前 25%；或旅游类名片',
  neighborhood: '城区常住人口 ≥ 300 万（七普，population 图层），或常住人口 ≥ 800 万',
  encampment: '不使用（本项目不收录军事设施）',
};

const N = G.hexes.length;
const hexDistricts = new Array(N).fill(null);
const cols = {
  districts: { label: '建议城区', unit: '', desc: '依据真实证据推导的《文明》城区（规则见 civ.districtRules）', values: {} },
  districtCount: { label: '建议城区数', unit: '个', desc: '同上', values: {} },
  signature: { label: '城市特色', unit: '', desc: '最能代表城市的产业/文化名片（核实的别称 > 七普行业区位商 > 先进制造业集群 > 信息框别称）', values: {} },
};

for (const p of L.points) {
  const pr = p.props, code = pr.adcode;
  // 别称 + 核实的产业特色词都作为名片证据（口号不计）
  const nicks = [...(pr.nicknames || []), ...(pr.features || []).map((x) => ({ ...x, nick: x.text, feature: true }))];
  const nickOf = (re) => nicks.filter((n) => re.test(n.cat)).map((n) => (n.county ? n.county + '「' + n.nick + '」' : '「' + n.nick + '」'));
  const d = [];
  const add = (type, score, evidence) => { if (evidence.length && score >= 0.5) d.push({ type, name: DNAMES[type], score: +score.toFixed(2), evidence: evidence.join('；') }); };
  const myLq = lq[code] || [];
  const lqOf = (cat, min) => myLq.filter((x) => x.cat === cat && x.lq >= min);

  // 政府广场
  {
    const e = [];
    if (pr.isCapital) e.push(pr.provName + '省会');
    if (pr.kind === 'municipality') e.push(+pr.prov >= 810000 ? '特别行政区' : '直辖市');
    for (const x of pr.designations || []) if (/国家中心城市|副省级/.test(x) && e.length) e.push(x);
    add('government', e.length ? 1 : 0, e);
  }
  // 学院
  {
    const e = []; let s = 0;
    const u = cv('science', 'univCount', code), df = cv('science', 'univDoubleFirst', code), cas = cv('science', 'casInstitutes', code), rd = cv('science', ['rdIntensity2025'], code), kl = cv('science', 'keyLabs', code);
    if (u >= 10 || df > 0) { e.push(`普通高校 ${fmt(u)} 所${df ? '（双一流 ' + df + '）' : ''}`); s += Math.min(1, u / 60) + (df || 0) / 10; }
    if (cas > 0) { e.push(`中科院院属单位 ${cas} 个`); s += Math.min(1, cas / 10); }
    if (kl > 0 && e.length) e.push(`重点实验室 ${kl} 个`);
    if (rd >= 3) { e.push(`R&D 投入强度 ${rd}%`); s += 0.5; }
    if (pr.listedStar >= 5) { e.push(`科创板公司 ${pr.listedStar} 家`); s += Math.min(1, pr.listedStar / 50); }
    for (const x of lqOf('science', 2)) { e.push(`七普${x.label}就业是全国均值的 ${x.lq.toFixed(1)} 倍`); s += 0.5; }
    for (const n of nickOf(/^science$/)) { e.push('名片' + n); s += 0.5; }
    if (pr.hitech?.length && e.length) e.push(`国家高新区 ${pr.hitech.length} 个`);
    add('campus', s, e);
  }
  // 工业区
  {
    const e = []; let s = 0;
    const cl = (pr.clusters || []).filter((k) => k.status === '公布');
    if (cl.length) { e.push(`国家先进制造业集群：${cl.map((k) => k.name).join('、')}`); s += cl.length * 0.6; }
    const sec = cv('economy', 'secondaryShare', code), iva = cv('economy', 'industryVA', code);
    const zonesN = (pr.etdz?.length || 0) + (pr.hitech?.length || 0);
    if (zonesN >= 2 && sec >= 40) { e.push(`国家级经开区/高新区 ${zonesN} 个，第二产业占比 ${fmt(sec, 1)}%`); s += 0.5; }
    else if (zonesN >= 1) { e.push(`国家级经开区/高新区 ${zonesN} 个`); s += 0.3; }
    if (!(zonesN >= 2 && sec >= 40) && sec >= 45) { e.push(`第二产业占比 ${fmt(sec, 1)}%`); s += 0.3; }
    if (pr.listedManuf >= 10 && pr.listedManuf < 30) { e.push(`制造业 A 股 ${pr.listedManuf} 家`); s += 0.3; }
    if (pr.listedManuf >= 30) { e.push(`制造业 A 股 ${pr.listedManuf} 家`); s += Math.min(1.5, pr.listedManuf / 100); }
    for (const n of nickOf(/^industry|^energy:(coal|oil)/)) { e.push('名片' + n); s += 0.8; }
    for (const x of lqOf('industry', 3).slice(0, 2)) { e.push(`七普${x.label}就业是全国均值的 ${x.lq.toFixed(1)} 倍`); s += 0.6; }
    const coal = cv('energy', 'capCoalMW', code);
    if (coal >= 5000) { e.push(`煤电装机 ${fmt(coal / 1000, 1)} GW`); s += 0.4; }
    if (coalByCity[code] >= 8) { e.push(`煤矿 ${coalByCity[code]} 处`); s += Math.min(1, coalByCity[code] / 30 + 0.3); }
    const ms = cv('mining', 'majorSites', code);
    if (ms >= 5) { e.push(`重要矿产地 ${ms} 处`); s += 0.4; }
    if (e.length && iva) e.push(`工业增加值 ${fmt(iva)} 亿元`);
    add('industrial', s, e);
  }
  // 商业中心
  {
    const e = []; let s = 0;
    if (pr.tier && pr.tier <= 3) { e.push(`${pr.tierName}（第一财经 2025${pr.tierRank ? '，第 ' + pr.tierRank + ' 名' : ''}）`); s += (4 - pr.tier) * 0.5; }
    if (pr.fortune500?.length) { e.push(`世界 500 强总部 ${pr.fortune500.length} 家（${pr.fortune500.slice(0, 3).map((f) => f.name.replace(/(集团|股份)?有限(责任)?公司$/, '')).join('、')}${pr.fortune500.length > 3 ? '等' : ''}）`); s += Math.min(2, pr.fortune500.length / 10 + 0.5); }
    if (pr.listedA >= 50) { e.push(`A 股上市公司 ${pr.listedA} 家`); s += Math.min(2, pr.listedA / 200); }
    if (pr.listedFin >= 3) { e.push(`金融业 A 股 ${pr.listedFin} 家`); s += 0.3; }
    if (pr.ftz?.length) { e.push(`自贸试验区片区：${pr.ftz.slice(0, 3).join('、')}`); s += 0.3; }
    for (const n of nickOf(/^commerce$/)) { e.push('名片' + n); s += 0.8; }
    for (const x of lqOf('commerce', 2)) { e.push(`七普${x.label}就业是全国均值的 ${x.lq.toFixed(1)} 倍`); s += 0.4; }
    if (e.length && !(pr.tier && pr.tier <= 3) && !pr.fortune500?.length && pr.listedA < 50 && !nickOf(/^commerce$/).length && !lqOf('commerce', 2).length) e.length = 0; // 只有金融股/自贸片区不足以成立
    add('commercial', s, e);
  }
  // 港口
  {
    const e = []; let s = 0;
    const cargo = cv('transport', 'portCargo2025', code), teu = cv('transport', 'portTeu2025', code);
    if (cargo >= 1000) { e.push(`港口货物吞吐量 ${fmt(cargo)} 万吨${teu ? '，集装箱 ' + fmt(teu) + ' 万标箱' : ''}（2025）`); s += Math.min(2, cargo / 30000 + 0.5); }
    else if (harborPts[code]) { e.push(`港口 ${harborPts[code]} 处（transport 图层）`); s += 0.3; }
    for (const n of nickOf(/^harbor$/)) { e.push('名片' + n); s += 0.3; }
    for (const x of lqOf('harbor', 3)) { e.push(`七普${x.label}就业是全国均值的 ${x.lq.toFixed(1)} 倍`); s += 0.3; }
    add('harbor', s, e);
  }
  // 剧院广场
  {
    const e = []; let s = 0;
    const whs = cv('culture', 'whs', code), hc = cv('culture', ['historicCity', 'historicCityFlag'], code), m1 = cv('culture', 'museum1', code);
    const wb = cv('culture', 'wenbao', code), cs = cv('culture', 'cultureScore', code), th = cv('culture', 'theatres', code);
    const strong = whs > 0 || hc > 0 || (TH.cultureScore != null && cs >= TH.cultureScore);
    if (strong) {
      if (whs > 0) e.push(`世界遗产 ${whs} 处`);
      if (hc > 0) e.push('国家历史文化名城');
      if (m1 > 0) e.push(`国家一级博物馆 ${m1} 座`);
      if (wb > 0) e.push(`全国重点文保单位 ${wb} 处`);
      if (th >= 10) e.push(`剧院/艺术中心 ${th} 座（OSM）`);
      s += Math.min(3, (cs || 0) / 100) + (whs || 0) * 0.2 + (hc ? 0.3 : 0);
    }
    for (const n of nickOf(/^culture$/)) { e.push('名片' + n); s += 0.6; }
    for (const x of lqOf('culture', 2)) { e.push(`七普${x.label}就业是全国均值的 ${x.lq.toFixed(1)} 倍`); s += 0.4; }
    add('theater', s, e);
  }
  // 圣地
  {
    const e = []; let s = 0;
    const named = faithNamed[code] || [];
    const hm = named.filter((x) => x.kind === 'holy_mountain'), kt = named.filter((x) => x.kind !== 'holy_mountain');
    if (hm.length) { e.push(`名山：${hm.map((x) => x.name).join('、')}`); s += hm.length; }
    if (kt.length) { e.push(`全国重点寺观 ${kt.length} 座（${kt.slice(0, 3).map((x) => x.name).join('、')}${kt.length > 3 ? '等' : ''}）`); s += Math.min(1.5, kt.length * 0.3); }
    const ns = cv('religion', 'notableSites', code), st = cv('religion', 'sites', code);
    if (TH.notableSites && ns >= TH.notableSites) { e.push(`知名宗教场所 ${ns} 处`); s += Math.min(1, ns / 30); }
    if (TH.faithSites && st >= TH.faithSites && !e.length) { e.push(`宗教场所 ${fmt(st)} 处（前 10%）`); s += 0.4; }
    const dom = cv('religion', 'dominantTradition', code);
    if (e.length && dom) e.push('主导传统：' + dom);
    for (const n of nickOf(/^faith$/)) { e.push('名片' + n); s += 0.8; }
    add('holy', s, e);
  }
  // 航空港
  {
    const e = []; let s = 0;
    const pax = cv('transport', 'airportPax2025', code);
    if (pax >= 1e7) { e.push(`机场旅客吞吐量 ${wan(pax)}人次（2025）`); s += Math.min(2, pax / 5e7 + 0.5); }
    const av = (pr.clusters || []).filter((k) => /航空|飞机|低空/.test(k.name));
    if (av.length) { e.push(`航空类集群：${av.map((k) => k.name + (k.status === '公示' ? '（公示）' : '')).join('、')}`); s += 0.5; }
    for (const x of lqOf('aerodrome', 3)) { e.push(`七普${x.label}就业是全国均值的 ${x.lq.toFixed(1)} 倍`); s += 0.3; }
    if (e.length && !(pax >= 1e7) && !av.length) e.length = 0;
    add('aerodrome', s, e);
  }
  // 水坝
  {
    const e = []; let s = 0;
    const hy = cv('energy', 'capHydroMW', code);
    if (dams[code]) { e.push(`百万千瓦级常规水电站 ${dams[code]} 座`); s += 0.5 * dams[code]; }
    if (e.length && pumped[code]) e.push(`另有百万千瓦级抽水蓄能电站 ${pumped[code]} 座（不计分）`);
    if (hy >= 3000) { e.push(`水电装机 ${fmt(hy / 1000, 1)} GW`); s += Math.min(2, hy / 10000); }
    for (const n of nickOf(/^energy:hydro$/)) { e.push('名片' + n); s += 0.5; }
    add('dam', s, e);
  }
  // 娱乐区（旅游）
  {
    const e = []; let s = 0;
    const a5 = cv('culture', 'a5', code), np = cv('culture', 'nationalPark', code), sc = cv('culture', 'scenic', code), ts = cv('culture', 'tourismScore', code);
    if (a5 >= 2 || np > 0 || (TH.tourismScore != null && ts >= TH.tourismScore)) {
      if (a5 > 0) e.push(`5A 级景区 ${a5} 处`);
      if (np > 0) e.push('国家公园');
      if (sc > 0) e.push(`国家级风景名胜区 ${sc} 处`);
      s += Math.min(3, (ts || 0) / 20) + (a5 || 0) * 0.15;
    }
    for (const n of nickOf(/^tourism$/)) { e.push('名片' + n); s += 0.6; }
    add('entertainment', s, e);
  }
  // 社区
  {
    const e = []; let s = 0;
    const core = cv('population', 'urbanCore2020', code), pop = cv('population', 'pop2020', code);
    if (core >= 3e6) { e.push(`城区常住人口 ${wan(core)}（七普）`); s += Math.min(3, core / 5e6); }
    else if (pop >= 8e6) { e.push(`常住人口 ${wan(pop)}（七普）`); s += 0.5; }
    add('neighborhood', s, e);
  }

  d.sort((a, b) => b.score - a.score);
  pr.districts = d;

  // 城市特色
  let sig = null;
  const sigLq = myLq.find((x) => !['ind_railway', 'ind_water', 'ind_air'].includes(x.k));
  const prio = (c) => ['industry', 'energy', 'science', 'commerce', 'harbor', 'food'].findIndex((p) => c.startsWith(p));
  const vn = nicks.filter((n) => prio(n.cat) >= 0).sort((a, b) => prio(a.cat) - prio(b.cat) || (a.county ? 1 : 0) - (b.county ? 1 : 0));
  const vNick = vn.filter((n) => !n.feature), vFeat = vn.filter((n) => n.feature);
  const sigOf = (n, from) => ({ text: n.county ? `${n.county}·${n.nick}` : n.nick, from, src: n.src });
  if (vNick.length) sig = sigOf(vNick[0], '别称（维基百科核实）');
  else if (sigLq && sigLq.lq >= 3) sig = { text: `${sigLq.label}重镇`, from: `七普就业区位商 ${sigLq.lq.toFixed(1)}` };
  else if (vFeat.length) sig = sigOf(vFeat[0], '产业特色（维基百科核实）');
  else if ((pr.clusters || []).some((k) => k.status === '公布')) { const k = pr.clusters.find((k) => k.status === '公布'); sig = { text: k.name.replace(/^.*?(市|地区)/, '').replace(/集群$/, ''), from: '国家先进制造业集群' }; }
  else if ((pr.nicknames || []).length) sig = { text: pr.nicknames[0].nick, from: '别称', src: pr.nicknames[0].src };
  pr.signature = sig;

  if (d.length) { cols.districts.values[code] = d.map((x) => x.name).join('、'); cols.districtCount.values[code] = d.length; }
  else cols.districtCount.values[code] = 0;
  if (sig) cols.signature.values[code] = sig.text;
  // 两市行政中心同格（太原/晋中、珠海/澳门）：取较大值，不让后写入的城市覆盖
  if (p.hex >= 0) hexDistricts[p.hex] = Math.max(hexDistricts[p.hex] ?? 0, d.length);
}

for (const [k, c] of Object.entries(cols)) L.city[k] = c;
for (const t of Object.keys(DNAMES)) {
  L.city['d_' + t] = { label: '城区·' + DNAMES[t], unit: '分', desc: '证据强度分（0 = 无）；规则：' + rulesDoc[t], values: Object.fromEntries(L.points.map((p) => [p.props.adcode, p.props.districts.find((x) => x.type === t)?.score || 0])) };
}
L.hex.districtCount = { label: '建议城区数', unit: '个', desc: '城市行政中心所在格；两市同格时取较大值', values: hexDistricts };
L.civ = {
  ...(L.civ || {}),
  districtRules: rulesDoc,
  districtNames: DNAMES,
  layersUsed: used,
  note: '城区由 pipeline/cities-districts.mjs 按 data/layers 中当时已有的图层推导；文化、宗教、旅游图层生成后重跑即可补齐剧院广场 / 圣地 / 娱乐区证据。',
};
writeLayer('cities', L);
const cnt = {};
for (const p of L.points) for (const d of p.props.districts) cnt[d.name] = (cnt[d.name] || 0) + 1;
console.log('districts: layers used', used.join(','), cnt);
