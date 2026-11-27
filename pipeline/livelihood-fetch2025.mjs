// livelihood 领域 · 2025 年数据下载器（只下载并缓存到 raw/livelihood/hhk/，可重复运行，已缓存的不再请求）
//   node pipeline/livelihood-fetch2025.mjs
// 来源：红黑统计公报库 tjgb.hongheiku.com —— 全文转载各省、各地级市统计局发布的
//   《20xx年国民经济和社会发展统计公报》（每篇正文页标注“来源：××统计局”）。
//   tjcn.org 只更新到 2023 年公报，2024/2025 年公报改从这里取。
// 流程：年度索引页（2025=68085.html、2024=57063.html）→ 按“××省(n)：”分节得到省/地级地名 → 地名标签页 → 2025、2024 年公报正文。
// 直辖市（京津沪渝）各节列的是区县，只取直辖市本身的公报。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/livelihood/hhk');
const UA = 'chinaciv-research/0.1 (public-data research script)';
const BASE = 'https://tjgb.hongheiku.com';
export const HHK_INDEX = { 2025: `${BASE}/68085.html`, 2024: `${BASE}/57063.html` };
const MUNI = new Set(['北京市', '天津市', '上海市', '重庆市']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(RAW, { recursive: true });

async function get(url, file, { tries = 4, wait = 1500 } = {}) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return fs.readFileSync(file, 'utf8');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let k = 0; k < tries; k++) {
    await sleep(wait * (k + 1));
    try {
      const res = await fetch(encodeURI(decodeURI(url)), { headers: { 'User-Agent': UA } });
      if (res.status === 404) { console.warn('404', url); return null; }
      if (!res.ok) { console.warn(res.status, url); continue; }
      const s = await res.text();
      fs.writeFileSync(file, s);
      return s;
    } catch (e) { console.warn('ERR', url, e.message); }
  }
  return null;
}

// 年度索引页 → [{name, section}]；section 为“2025中国”（省级）或省名（其下为地级/县级）
export function parseIndex(s) {
  const out = [];
  // 省级一节：<h2>2025中国：</h2>(31)：</b><a…>
  const iProv = s.indexOf('中国：</h2>');
  const parts = s.slice(iProv).split(/<b>([^<(]*)\((\d+)\)：<\/b>/);
  // parts[0] = 省级一节；之后每 3 项一组 [节名, 数量, 内容]
  const links = (h) => [...h.matchAll(/<a href="http:\/\/tjgb\.hongheiku\.com\/tag\/([^"]+)">([^<]+)<\/a>/g)].map((m) => m[2].trim());
  const head = parts[0].split(/<\/br>\s*<\/br>/)[0];
  for (const n of links(head)) out.push({ name: n, section: 'province' });
  for (let k = 1; k + 2 < parts.length + 1; k += 3) {
    const sec = parts[k].trim(), body = (parts[k + 2] || '').split(/<\/br>\s*<\/br>|<h2/)[0];
    for (const n of links(body)) out.push({ name: n, section: sec });
  }
  return out;
}

// 标签页 → 该地区各年公报链接
const norm = (x) => x.replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|自治州|地区|省|市|盟|州)$/, '');
// 标题里的地名可能是简称（如“甘南州”对应标签“甘南藏族自治州”）：去掉行政后缀后比较，地级再允许前缀匹配
export function parseTag(s, name, section = '') {
  const out = [];
  for (const m of s.matchAll(/href="(https:\/\/tjgb\.hongheiku\.com\/(?:[a-z0-9]+\/)*(\d+)\.html)"[^>]*>([\s\S]{0,300}?)<\/a>/g)) {
    const t = m[3].replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    // 标题两种写法：“2025年广州市国民经济…”与“安徽省2025年国民经济…”（列表里还可能前缀年份标签“2024”）
    const tm = t.match(/^(?:20\d\d(?!年))?(.*?)国民经济和社会发展统计公报/);
    if (!tm) continue;
    const yy = tm[1].match(/(20\d\d)年/);
    if (!yy) continue;
    const ym = [null, yy[1]];
    const t2 = tm[1].replace(/20\d\d年?/g, '');
    // 省级标签页也会列出同名地级市（如吉林省/吉林市），省级只接受全名或不带“市”的简称
    const ok = t2 === name || (section === 'province'
      ? norm(t2) === norm(name) && !/市$/.test(t2) || (MUNI.has(name) && t2 === name)
      : norm(t2) === norm(name) || (norm(t2).length >= 2 && name.startsWith(norm(t2))));
    if (!ok) continue;
    out.push({ year: +ym[1], id: m[2], url: m[1] });
  }
  const seen = new Set();
  return out.filter((e) => (seen.has(e.id) ? false : seen.add(e.id)));
}

// 国家统计局：2025 年全国统计公报（全国收入/消费/医疗，用于核对省级加权均值）、2025 年平均工资发布
const NBS = path.join(ROOT, 'raw/livelihood/nbs');
await get('https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html', path.join(NBS, 'gb2025.htm'));
await get('https://www.stats.gov.cn/sj/zxfb/202605/t20260515_1963707.html', path.join(NBS, 'wage2025.htm'));
// 分省平均工资 2025：《中国统计年鉴2026》网络版未上线，手工转录见 raw/livelihood/transcribed/wage2025_province.csv

const regions = new Map();
for (const [yr, url] of Object.entries(HHK_INDEX)) {
  const s = await get(url, path.join(RAW, `index_${yr}.htm`));
  if (!s) continue;
  for (const r of parseIndex(s)) {
    if (MUNI.has(r.section)) continue;               // 直辖市下的区县不取
    const k = r.section + '|' + r.name;
    if (!regions.has(k)) regions.set(k, r);
  }
}
console.log('regions', regions.size);
const index = [];
let nTag = 0;
for (const r of regions.values()) {
  const s = await get(`${BASE}/tag/${r.name}`, path.join(RAW, 'tag', `${r.name}.htm`));
  nTag++;
  if (!s) continue;
  const arts = parseTag(s, r.name, r.section).filter((e) => e.year >= 2024);
  for (const e of arts) {
    const f = path.join(RAW, 'gb', `${e.id}.htm`);
    const ok = await get(e.url, f);
    index.push({ name: r.name, section: r.section, year: e.year, id: e.id, url: e.url, cached: !!ok });
  }
  if (nTag % 25 === 0) console.log('tags', nTag, 'articles', index.length);
}
fs.writeFileSync(path.join(RAW, 'index.json'), JSON.stringify(index, null, 1));
const cnt = {}; for (const e of index) cnt[e.year] = (cnt[e.year] || 0) + 1;
console.log('done', index.length, cnt);
