// 解析 tjcn.org 缓存的地级市统计公报 → raw/livelihood/tjcn/parsed.json
// 被 pipeline/livelihood.mjs 调用，也可单独运行：node pipeline/livelihood-bulletins.mjs
import fs from 'node:fs';
import path from 'node:path';
import iconv from 'iconv-lite';
import { ROOT, loadCounties } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/livelihood/tjcn');
export const TJCN_DIRS = {
  '03hb': 130000, '04sx': 140000, '05nmg': 150000, '06ln': 210000, '07jl': 220000, '08hlj': 230000,
  '10js': 320000, '11zj': 330000, '12ah': 340000, '13fj': 350000, '14jx': 360000, '15sd': 370000,
  '16hn': 410000, '17hb': 420000, '18hn': 430000, '19gd': 440000, '20gx': 450000, '21hn': 460000,
  '23sc': 510000, '24gz': 520000, '25yn': 530000, '26xz': 540000, '27sx': 610000, '28gs': 620000,
  '29qh': 630000, '30nx': 640000, '31xj': 650000,
};

function text(id) {
  const files = fs.readdirSync(path.join(RAW, 'gb')).filter((f) => f === `${id}.htm` || f.startsWith(`${id}_`))
    .sort((a, b) => (+(a.match(/_(\d+)/)?.[1] || 1)) - (+(b.match(/_(\d+)/)?.[1] || 1)));
  let out = '';
  for (const f of files) {
    const s = iconv.decode(fs.readFileSync(path.join(RAW, 'gb', f)), 'gbk');
    // 只取正文区域（去掉导航）
    out += s.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/[ \t\r\n　]+/g, '');
  }
  return out;
}

const NUM = '(\\d+(?:\\.\\d+)?)';
const VERB = '(?:为|是|达到|达|共|有|总计|合计|实现)?';
function num(m, wan) { if (!m) return null; let v = parseFloat(m); return wan ? Math.round(v * 1e4) : v; }

export function parseBulletin(t) {
  const r = {};
  const pick = (re, wanIdx) => { const m = t.match(re); return m ? num(m[1], wanIdx && m[2]) : null; };
  // 收入
  r.income = pick(new RegExp(`(?:全体|全市|全州|全盟|全地区|全区)居民人均可支配收入${VERB}${NUM}元`));
  if (r.income == null) r.income = pick(new RegExp(`(?<!城镇|农村|城市|农民|城镇常住|农村常住|城镇家庭|农村家庭)居民人均可支配收入${VERB}${NUM}元`));
  r.incomeUrban = pick(new RegExp(`城镇(?:常住)?居民(?:人均)?可支配收入${VERB}${NUM}元`));
  r.incomeRural = pick(new RegExp(`(?:农村(?:常住)?居民|农民)(?:人均)?可支配收入${VERB}${NUM}元`));
  // 消费
  r.consumption = pick(new RegExp(`(?:全体|全市|全州|全盟|全地区|全区)居民人均(?:生活)?消费(?:性)?支出${VERB}${NUM}元`));
  if (r.consumption == null) r.consumption = pick(new RegExp(`(?<!城镇|农村|城市|农民|城镇常住|农村常住|城镇家庭|农村家庭)居民人均(?:生活)?消费(?:性)?支出${VERB}${NUM}元`));
  r.consumptionUrban = pick(new RegExp(`城镇(?:常住)?居民(?:人均)?(?:生活)?消费(?:性)?支出${VERB}${NUM}元`));
  r.consumptionRural = pick(new RegExp(`(?:农村(?:常住)?居民|农民)(?:人均)?(?:生活)?消费(?:性)?支出${VERB}${NUM}元`));
  // 常住人口
  const pm = t.match(new RegExp(`年末(?:全市|全州|全盟|全地区|全区)?常住(?:总)?人口${VERB}${NUM}万人`));
  r.pop = pm ? Math.round(parseFloat(pm[1]) * 1e4) : null;
  if (r.pop == null) { const m2 = t.match(new RegExp(`年末(?:全市|全州|全盟|全地区|全区)?常住(?:总)?人口${VERB}(\\d{5,9})人`)); if (m2) r.pop = +m2[1]; }
  if (r.pop == null) { const m3 = t.match(new RegExp(`年末(?:全市|全州|全盟|全地区|全区)?总人口${VERB}${NUM}万人(?:[^。]{0,30}常住)`)); if (m3) r.pop = Math.round(parseFloat(m3[1]) * 1e4); }
  r.urbanRate = pick(new RegExp(`(?:常住人口)?城镇化率${VERB}${NUM}[%％]`));
  // 医疗：床位（排除养老/福利/民政床位）
  const bedRe = new RegExp(`床位(?:数|总数)?(?:\\(张\\)|（张）)?${VERB}${NUM}(万)?张`, 'g');
  let m; r.beds = null;
  while ((m = bedRe.exec(t))) {
    const pre = t.slice(Math.max(0, m.index - 50), m.index);
    if (/养老|福利|民政|社会|敬老|救助|托养|护理院|收养|老年/.test(pre.slice(-20))) continue;
    if (/每千|千人/.test(pre.slice(-12))) continue;
    if (!/医|卫生/.test(pre)) continue;
    if (/公立医院|民营医院|乡镇卫生院|社区卫生/.test(pre.slice(-10))) continue;
    r.beds = num(m[1], m[2]); break;
  }
  const docRe = new RegExp(`执业(?:（助理）|\\(助理\\)|医师和执业助理|医师及执业助理|医师和助理|助理)?医师(?:（助理医师）|\\(助理医师\\)|和助理医师|及助理医师|（含助理医师）)?(?:数)?${VERB}${NUM}(万)?(?:人|名)`, 'g');
  r.doctors = null;
  while ((m = docRe.exec(t))) {
    const pre = t.slice(Math.max(0, m.index - 20), m.index);
    // 只排除“每千人口/每万人口”这类密度指标；“卫生技术人员X万人；其中执业医师Y万人”是正常总量
    if (/每千|千人口|每万人|万人口/.test(pre.slice(-12))) continue;
    // 跳过“其中医院xx个…执业医师”之类的分机构子项
    const seg = t.slice(Math.max(0, m.index - 80), m.index).split(/[。；;]/).pop();
    if (/医院\d+(?:个|家|所)|卫生院\d+(?:个|家|所)|妇幼|疾病预防|社区卫生服务中心\d|乡镇卫生院|村卫生室\d/.test(seg)) continue;
    r.doctors = num(m[1], m[2]); break;
  }
  return r;
}

export function buildBulletinTable() {
  const idx = JSON.parse(fs.readFileSync(path.join(RAW, 'index.json'), 'utf8'));
  const C = loadCounties();
  const cities = Object.values(C.cities);
  const strip = (s) => s.replace(/(市|地区|盟|州|自治州|林区)$/, '');
  const match = (name, prov) => {
    const cand = cities.filter((c) => c.prov === prov && c.kind !== 'province');
    let c = cand.find((x) => x.name === name);
    if (!c) { const s = strip(name); const l = cand.filter((x) => x.name.startsWith(s) && s.length >= 2); if (l.length === 1) c = l[0]; }
    return c || null;
  };
  const out = {}; const unmatched = []; const years = {};
  const groups = new Map();
  for (const e of idx) {
    const prov = TJCN_DIRS[e.dir];
    if (/省$|自治区$/.test(e.name)) continue;
    const c = match(e.name, prov);
    if (!c) { unmatched.push(e.name + e.year); continue; }
    if (!groups.has(c.adcode)) groups.set(c.adcode, []);
    groups.get(c.adcode).push(e);
  }
  for (const [ad, arr] of groups) {
    arr.sort((a, b) => b.year - a.year);
    const rec = { name: C.cities[ad].name, src: {} };
    for (const e of arr) {
      if (!fs.existsSync(path.join(RAW, 'gb', `${e.id}.htm`))) continue;
      const p = parseBulletin(text(e.id));
      (years[ad] ??= []).push({ year: e.year, url: e.url, ...p });   // 逐年原始解析值（供按年份分组选取）
      for (const [k, v] of Object.entries(p)) {
        if (v == null || rec[k] != null) continue;
        rec[k] = v; rec.src[k] = { year: e.year, url: e.url };
      }
    }
    out[ad] = rec;
  }
  return { byCity: out, years, unmatched: [...new Set(unmatched)] };
}

// ================= 2024/2025 年公报：红黑统计公报库 tjgb.hongheiku.com 全文转载 =================
// 缓存由 pipeline/livelihood-fetch2025.mjs 下载到 raw/livelihood/hhk/（index.json + gb/<id>.htm，UTF-8）
const HHK = path.join(ROOT, 'raw/livelihood/hhk');

// 取正文：标题“正文”之后到“标签：”之前；去掉脚注编号 [12] ［12］
export function hhkText(id) {
  const s = fs.readFileSync(path.join(HHK, 'gb', id + '.htm'), 'utf8');
  let b = s.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&[a-z]+;/g, '').replace(/[ \t\r\n　]+/g, '');
  const i = b.indexOf('当前位置：'); if (i >= 0) b = b.slice(i);
  const j = b.lastIndexOf('标签：'); if (j > 0) b = b.slice(0, j);
  const src = (b.match(/来源：([^选]{2,30}?)(?:选择区域|$)/) || [])[1] || null;
  return { text: b.replace(/[\[［]\d+[\]］]/g, '').replace(/,/g, '，'), source: src };
}

// 在 parseBulletin 基础上补充 2024/2025 年公报常见写法：
//   “居民家庭人均消费支出”“常住居民人均生活消费支出”“农村牧区居民”“城镇居民收入（海南）”“年末全省常住人口”
//   “执业医师X万人，执业助理医师Y万人”分列（相加）；并提取收入/消费的名义增速
export function parseBulletin2(t) {
  const r = parseBulletin(t);
  const pickM = (re) => t.match(re);
  const val = (m, wan) => (m ? num(m[1], wan && m[2]) : null);
  const SCOPE = '(?:全体|全市|全州|全盟|全地区|全区|全省|全自治区|全县|全年)?(?:全体)?';
  // 排除“城镇/农村”前缀（含“城镇常住居民”被拆开匹配的情况）
  const NOT_UR = '(?<!城镇|农村|城市|牧区|镇常住|村常住|城镇家庭|农村家庭)';
  // 全体值取正文中最早出现的那一处：省级公报后文常有“长株潭地区全体居民…”“脱贫县农村居民…”等分区域值
  const earliest = (re, k) => {
    let best = null;
    for (const m of t.matchAll(new RegExp(re, 'g'))) {
      const pre = t.slice(Math.max(0, m.index - 8), m.index);
      if (/(?<!全)地区$|区域|脱贫|低收入|片区|城区$|乡村$/.test(pre)) continue;
      best = m; break;
    }
    if (best) r[k] = val(best);
  };
  r.income = null; r.consumption = null;   // 不沿用 parseBulletin 的全体值（其回退正则会把“农村牧区居民…”当成全体）
  earliest(NOT_UR + SCOPE + '(?:常住)?居民人均可支配收入' + VERB + NUM + '元', 'income');
  // “全体居民人均可支配收入41652元…其中，城镇居民50467元…农村居民27976元”（省略“人均可支配收入”字样）
  for (const [head, u, ru] of [['居民人均可支配收入', 'incomeUrban', 'incomeRural'], ['居民人均(?:生活)?消费(?:性)?支出', 'consumptionUrban', 'consumptionRural']]) {
    const m = pickM(new RegExp(head + VERB + NUM + '元[^。]{0,40}?城镇(?:常住)?居民' + VERB + NUM + '元[^。]{0,40}?农村(?:牧区)?(?:常住)?居民' + VERB + NUM + '元'));
    if (m) { if (r[u] == null) r[u] = +m[2]; if (r[ru] == null) r[ru] = +m[3]; }
  }
  earliest(NOT_UR + SCOPE + '(?:常住)?居民(?:家庭)?人均(?:生活)?消费(?:性)?支出' + VERB + NUM + '元', 'consumption');
  const fill = (k, re) => { if (r[k] == null) { const m = pickM(re); if (m) r[k] = val(m); } };
  fill('incomeUrban', new RegExp('城镇(?:常住)?居民(?:人均)?(?:可支配)?收入' + VERB + NUM + '元'));
  fill('incomeRural', new RegExp('(?:农村(?:牧区)?(?:常住)?居民|农牧民)(?:人均)?(?:可支配)?收入' + VERB + NUM + '元'));
  fill('consumptionUrban', new RegExp('城镇(?:常住)?居民(?:家庭)?(?:人均)?(?:生活)?消费(?:性)?支出' + VERB + NUM + '元'));
  fill('consumptionRural', new RegExp('(?:农村(?:牧区)?(?:常住)?居民|农牧民)(?:家庭)?(?:人均)?(?:生活)?消费(?:性)?支出' + VERB + NUM + '元'));
  if (r.pop == null) {
    const m = pickM(new RegExp('年末(?:全省|全市|全州|全盟|全地区|全区|全自治区)?常住(?:总)?人口' + VERB + NUM + '万人'));
    if (m) r.pop = Math.round(parseFloat(m[1]) * 1e4);
  }
  // “年末全省总人口为2296.69万人，其中，城镇常住人口…”（吉林：总人口即常住口径）
  if (r.pop == null) {
    const m = pickM(new RegExp('年末(?:全省|全市|全州|全盟|全地区|全区|全自治区)?总人口' + VERB + NUM + '万人(?=[^。]{0,30}常住)'));
    if (m) r.pop = Math.round(parseFloat(m[1]) * 1e4);
  }
  if (r.urbanRate == null) { const m = pickM(new RegExp('城镇化率[）)]?' + VERB + NUM + '[%％]')); if (m) r.urbanRate = +m[1]; }
  // 执业医师与执业助理医师分列：相加
  const sep = pickM(new RegExp('执业医师' + VERB + NUM + '(万)?人[，、；;]?(?:其中)?执业助理医师' + VERB + NUM + '(万)?人'));
  if (sep) r.doctors = num(sep[1], sep[2]) + num(sep[3], sep[4]);
  // “执业（助理）医师、注册护士分别为13.8万人和15.6万人”（北京）
  if (r.doctors == null) {
    const m = pickM(new RegExp('执业(?:（助理）|\\(助理\\))?医师、注册护士分别(?:为|是|达到)?' + NUM + '(万)?人'));
    if (m) r.doctors = num(m[1], m[2]);
  }
  // 名义增速：紧跟在数值后的“比上年(名义)增长x%”
  const esc = (v) => String(v).replace('.', '\\.');
  const growth = (head, v) => {
    const m = pickM(new RegExp(head + VERB + esc(v) + '元[，,]?(?:比上年|同比)?(?:增加\\d+(?:\\.\\d+)?元[，,]?)?(?:名义)?(?:增长|(下降))(\\d+(?:\\.\\d+)?)[%％]'));
    return m ? (m[1] ? -1 : 1) * +m[2] : null;
  };
  r.incomeGrowth = r.income != null ? growth('居民人均可支配收入', r.income) : null;
  r.consumptionGrowth = r.consumption != null ? growth('人均(?:生活)?消费(?:性)?支出', r.consumption) : null;
  return r;
}

// hhk 表：{ byProv: {adcode: {year: rec}}, byCity: {adcode: {year: rec}}, unmatched }
export function buildHhkTable() {
  const fi = path.join(HHK, 'index.json');
  if (!fs.existsSync(fi)) return { byProv: {}, byCity: {}, unmatched: [] };
  const idx = JSON.parse(fs.readFileSync(fi, 'utf8'));
  const C = loadCounties();
  const cities = Object.values(C.cities);
  const provOf = {}; for (const c of cities) provOf[c.provName] = c.prov;
  const norm = (s) => s.replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|自治州|地区|林区|省|市|盟|州)$/, '');
  const match = (name, prov) => {
    const cand = cities.filter((c) => c.prov === prov && c.kind !== 'province' && c.kind !== 'municipality');
    let c = cand.find((x) => x.name === name);
    if (!c) { const s = norm(name); const l = cand.filter((x) => s.length >= 2 && (norm(x.name) === s || x.name.startsWith(s))); if (l.length === 1) c = l[0]; }
    return c || null;
  };
  const byProv = {}, byCity = {}, unmatched = [];
  for (const e of idx) {
    if (!fs.existsSync(path.join(HHK, 'gb', e.id + '.htm'))) continue;
    const { text: t, source } = hhkText(e.id);
    const rec = { ...parseBulletin2(t), year: e.year, url: e.url, source };
    if (e.section === 'province') {
      const ad = provOf[e.name];
      if (!ad) { unmatched.push(e.name); continue; }
      (byProv[ad] ??= {})[e.year] = rec;
    } else {
      const prov = provOf[e.section];
      const c = prov ? match(e.name, prov) : null;
      if (!c) { unmatched.push(e.section + e.name); continue; }   // 县级市、区县等不在地级表中
      (byCity[c.adcode] ??= {})[e.year] = { ...rec, name: e.name };
    }
  }
  return { byProv, byCity, unmatched: [...new Set(unmatched)] };
}

if (process.argv[1] && process.argv[1].endsWith('livelihood-bulletins.mjs')) {
  const t = buildBulletinTable();
  fs.writeFileSync(path.join(RAW, 'parsed.json'), JSON.stringify(t, null, 1));
  const n = Object.keys(t.byCity).length;
  const cnt = (k) => Object.values(t.byCity).filter((r) => r[k] != null).length;
  console.log('cities', n, 'income', cnt('income'), 'urban', cnt('incomeUrban'), 'rural', cnt('incomeRural'), 'cons', cnt('consumption'), 'beds', cnt('beds'), 'doctors', cnt('doctors'), 'pop', cnt('pop'));
  console.log('unmatched', t.unmatched.join(' '));
}
