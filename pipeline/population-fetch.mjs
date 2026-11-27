// 人口领域 · 下载器（缓存到 raw/population/）
// 1) WorldPop 2020 China 1km UN-adjusted (unconstrained) GeoTIFF
// 2) citypopulation.de 中国分县表（七普 2020 / 六普 2010 / 五普 2000 常住人口，来源注明为 NBS）
//    + 每个县级、地级、省级单位的详情页（七普性别、城乡、年龄结构）
// 3) 国家统计局 data.stats.gov.cn 分省年度数据（年末常住人口、城镇人口、城镇化率）
// 用法: node pipeline/population-fetch.mjs [--no-details]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/population');
const CP = path.join(RAW, 'cp');
fs.mkdirSync(CP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'chinaciv-research/0.1';

async function fetchCached(url, file, { delay = 1200, minSize = 2000, binary = false } = {}) {
  if (fs.existsSync(file) && fs.statSync(file).size >= minSize) return fs.readFileSync(file, binary ? undefined : 'utf8');
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (res.status === 404) { console.warn('404', url); return null; }
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(file, buf);
      await sleep(delay);
      return binary ? buf : buf.toString('utf8');
    } catch (e) {
      console.warn('retry', i, url, e.message);
      await sleep(3000 * (i + 1));
    }
  }
  console.warn('FAILED', url);
  return null;
}

// ---- 1. WorldPop ----
const WP_URL = 'https://data.worldpop.org/GIS/Population/Global_2000_2020_1km_UNadj/2020/CHN/chn_ppp_2020_1km_Aggregated_UNadj.tif';
await fetchCached(WP_URL, path.join(RAW, 'chn_ppp_2020_1km_Aggregated_UNadj.tif'), { binary: true, minSize: 1e7, delay: 0 });
// 香港、澳门不在 CHN 栅格里，单独下载
for (const iso of ['HKG', 'MAC', 'TWN']) {
  const u = `https://data.worldpop.org/GIS/Population/Global_2000_2020_1km_UNadj/2020/${iso}/${iso.toLowerCase()}_ppp_2020_1km_Aggregated_UNadj.tif`;
  await fetchCached(u, path.join(RAW, `${iso.toLowerCase()}_ppp_2020_1km_Aggregated_UNadj.tif`), { binary: true, minSize: 1000, delay: 500 });
}

// ---- 2. citypopulation.de ----
const PROV_SLUGS = ['beijing', 'tianjin', 'hebei', 'shanxi', 'neimenggu', 'liaoning', 'jilin', 'heilongjiang', 'shanghai', 'jiangsu', 'zhejiang', 'anhui', 'fujian', 'jiangxi', 'shandong', 'henan', 'hubei', 'hunan', 'guangdong', 'guangxi', 'hainan', 'chongqing', 'sichuan', 'guizhou', 'yunnan', 'xizang', 'shaanxi', 'gansu', 'qinghai', 'ningxia', 'xinjiang', 'hongkong', 'macau'];
const BASE = 'https://www.citypopulation.de';
const detailLinks = new Map();
for (const s of PROV_SLUGS) {
  const html = await fetchCached(`${BASE}/en/china/${s}/admin/`, path.join(CP, `list_${s}.html`));
  if (!html) continue;
  if (s === 'hongkong' || s === 'macau') continue; // 港澳只用分区总人口（列表页），不抓详情
  for (const m of html.matchAll(/onclick="javascript:sym\('(\d+)'\)"[\s\S]*?<td class="sc">(?:<a itemprop="url" href="([^"]+)")?/g)) {
    if (m[2]) detailLinks.set(m[1], m[2]);
  }
}
// 省级详情（年龄结构）
const provList = await fetchCached(`${BASE}/en/china/prov/admin/`, path.join(CP, 'list_prov.html'));
if (provList) for (const m of provList.matchAll(/onclick="javascript:sym\('(\d+)'\)"[\s\S]*?<td class="sc">(?:<a itemprop="url" href="([^"]+)")?/g)) {
  if (m[2]) detailLinks.set('P' + m[1], m[2]);
}
console.log('detail links', detailLinks.size);
if (!process.argv.includes('--no-details')) {
  let n = 0;
  for (const [code, href] of detailLinks) {
    const file = path.join(CP, `d_${code}.html`);
    await fetchCached(BASE + href, file, { delay: 250, minSize: 3000 });
    if (++n % 100 === 0) console.log('details', n, '/', detailLinks.size);
  }
}

// ---- 3. 维基百科（汇编自 NBS 七普公报 / 各省统计公报）----
// 注：data.stats.gov.cn easyquery 接口对本机 IP 返回 403 (WAF UrlACL)，年鉴 2025 只有图片版，故改用维基百科表格。
const WIKI = path.join(RAW, 'wiki');
fs.mkdirSync(WIKI, { recursive: true });
for (const t of ['中华人民共和国各省级行政区人口列表', '中華人民共和國城市人口排名']) {
  const u = 'https://zh.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'parse', page: t, prop: 'wikitext', format: 'json' });
  await fetchCached(u, path.join(WIKI, t + '.json'), { minSize: 5000, delay: 2000 });
}
console.log('done');
