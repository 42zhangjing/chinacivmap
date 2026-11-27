// livelihood 领域 · 下载器（只负责下载并缓存到 raw/livelihood/，可重复运行，已缓存的不再请求）
//   node pipeline/livelihood-fetch.mjs
// 1) 国家统计局《中国统计年鉴2025》表格图片（stats.gov.cn/sj/ndsj/2025/html/*.jpg）——人工转录见 raw/livelihood/transcribed/
// 2) 中国统计信息网 tjcn.org 转载的各地级市《国民经济和社会发展统计公报》（2024→2023→2022 取最新）
// 3) GitHub：46319943/3AHospital（三甲医院名单+坐标），hugohe3/70cityprice（70 城房价指数）
// 4) Wikipedia：省级预期寿命（中国疾控中心 CCDC Weekly 2019 + Global Data Lab 2022）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/livelihood');
const UA = 'chinaciv-research/0.1 (public-data research script)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(RAW, { recursive: true });

async function get(url, file, { binary = true, tries = 4, wait = 2000 } = {}) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return fs.readFileSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let k = 0; k < tries; k++) {
    await sleep(wait * (k + 1));
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (res.status === 404) { console.warn('404', url); return null; }
      if (!res.ok) { console.warn(res.status, url); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(file, buf);
      return buf;
    } catch (e) { console.warn('ERR', url, e.message); }
  }
  return null;
}

// ---------- 1. 统计年鉴图片 ----------
const NDSJ = ['C02-03', 'C02-05', 'C04-09', 'C06-18', 'C06-20', 'C06-24', 'C06-26', 'C06-30', 'C06-32',
  'C22-01', 'C22-03', 'C22-06', 'C22-08', 'C22-10', 'C25-02'];
for (const t of NDSJ) await get(`https://www.stats.gov.cn/sj/ndsj/2025/html/${t}.jpg`, path.join(RAW, 'ndsj2025', t + '.jpg'));
await get('https://www.stats.gov.cn/sj/ndsj/2025/left.htm', path.join(RAW, 'ndsj2025_left.htm'));
// 七普年鉴：家庭户住房面积
await get('https://www.stats.gov.cn/sj/pcsj/rkpc/7rp/zk/html/A0112.jpg', path.join(RAW, '7rp', 'A0112.jpg'));

// ---------- 2. 地级市统计公报（tjcn.org） ----------
const iconv = (await import('iconv-lite')).default;
export const TJCN_DIRS = {
  '03hb': 130000, '04sx': 140000, '05nmg': 150000, '06ln': 210000, '07jl': 220000, '08hlj': 230000,
  '10js': 320000, '11zj': 330000, '12ah': 340000, '13fj': 350000, '14jx': 360000, '15sd': 370000,
  '16hn': 410000, '17hb': 420000, '18hn': 430000, '19gd': 440000, '20gx': 450000, '21hn': 460000,
  '23sc': 510000, '24gz': 520000, '25yn': 530000, '26xz': 540000, '27sx': 610000, '28gs': 620000,
  '29qh': 630000, '30nx': 640000, '31xj': 650000,
};
const index = [];
for (const dir of Object.keys(TJCN_DIRS)) {
  for (let p = 1; p <= 6; p++) {
    const url = `http://www.tjcn.org/tjgb/${dir}/${p === 1 ? '' : `index_${p}.html`}`;
    const buf = await get(url, path.join(RAW, 'tjcn/list', `${dir}_${p}.htm`), { wait: 2000 });
    if (!buf) break;
    const s = iconv.decode(buf, 'gbk');
    const re = new RegExp(`href="(/tjgb/${dir}/(\\d+)\\.html)"[^>]*>([^<]+)<`, 'g');
    let m, years = [];
    while ((m = re.exec(s))) {
      const title = m[3].trim();
      const ym = title.match(/^(.+?)(20\d\d)年国民经济和社会发展统计公报/);
      if (!ym) continue;
      index.push({ dir, id: m[2], url: 'http://www.tjcn.org' + m[1], name: ym[1], year: +ym[2], title });
      years.push(+ym[2]);
    }
    if (years.length && Math.max(...years) < 2022) break;
  }
}
fs.writeFileSync(path.join(RAW, 'tjcn/index.json'), JSON.stringify(index, null, 1));
// 每个地区取最新一年；同时也下载次新年份，供缺项回退
const byName = new Map();
for (const e of index) { const k = e.dir + '|' + e.name; if (!byName.has(k)) byName.set(k, []); byName.get(k).push(e); }
let n = 0;
for (const [k, arr] of byName) {
  arr.sort((a, b) => b.year - a.year);
  for (const e of arr.filter((x) => x.year >= 2022).slice(0, 2)) {
    const f = path.join(RAW, 'tjcn/gb', `${e.id}.htm`);
    const buf = await get(e.url, f, { wait: 1500 });
    n++;
    if (!buf) continue;
    // 多页公报：xxx_2.html …
    const s = iconv.decode(buf, 'gbk');
    const pages = [...new Set((s.match(new RegExp(`${e.id}_(\\d+)\\.html`, 'g')) || []))];
    for (const pg of pages) await get(e.url.replace(`${e.id}.html`, pg), path.join(RAW, 'tjcn/gb', pg.replace('.html', '.htm')), { wait: 1500 });
  }
}
console.log('bulletins', n, 'regions', byName.size);

// ---------- 3. GitHub 数据集 ----------
await get('https://raw.githubusercontent.com/46319943/3AHospital/master/result.csv', path.join(RAW, 'gh/3AHospital_result.csv'));
await get('https://raw.githubusercontent.com/46319943/3AHospital/master/README.md', path.join(RAW, 'gh/3AHospital_README.md'));
await get('https://raw.githubusercontent.com/hugohe3/70cityprice/main/70cityprice.csv', path.join(RAW, 'gh/70cityprice.csv'));
await get('https://raw.githubusercontent.com/hugohe3/70cityprice/main/LICENSE', path.join(RAW, 'gh/70cityprice_LICENSE'));

// ---------- 4. Wikipedia ----------
for (const [lang, title] of [['en', 'List_of_Chinese_provincial-level_divisions_by_life_expectancy'], ['zh', '中国省级行政区人均可支配收入列表']]) {
  const u = `https://${lang}.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2&prop=text|revid&page=${encodeURIComponent(title)}`;
  await get(u, path.join(RAW, 'wiki', `${lang}-${title}.json`), { wait: 3000 });
}
console.log('done');
