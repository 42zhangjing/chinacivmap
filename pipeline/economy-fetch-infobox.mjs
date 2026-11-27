// economy 领域：抓取中文维基百科各地级/县级行政区条目的 wikitext（信息框含 GDP / GDP_as_of / GDPPC）
// 用法: node pipeline/economy-fetch-infobox.mjs [cities|counties|all] [--force]
// 缓存: raw/economy/infobox/<adcode>.json.gz  {adcode, title, revid?, retrieved, wikitext}
// 说明: MediaWiki API 对本机 IP 频繁 429，改用 index.php?action=raw（普通页面通道），串行、间隔 2.2s、退避重试。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT, loadCounties } from '../lib/grid.mjs';

const OUT = path.join(ROOT, 'raw/economy/infobox');
fs.mkdirSync(OUT, { recursive: true });
const FORCE = process.argv.includes('--force');
const MODE = process.argv[2] || 'all';
const UA = 'chinaciv-research/0.1 (public-data map project)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GAP = +(process.env.GAP_MS || 2200);

async function raw(title) {
  const url = 'https://zh.wikipedia.org/w/index.php?action=raw&title=' + encodeURIComponent(title);
  for (let k = 0; k < 6; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (r.status === 404) return null;
      const t = await r.text();
      if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
      return t;
    } catch (e) {
      const w = 5000 * 2 ** k; console.warn('  retry', title, e.message, 'wait', w); await sleep(w);
    }
  }
  return undefined; // 网络失败（区别于 404）
}

// 返回 {title, wikitext} 或 null；会跟随重定向（最多 2 跳）
async function resolve(title) {
  let t = title;
  for (let hop = 0; hop < 3; hop++) {
    const w = await raw(t);
    await sleep(GAP);
    if (w == null) return w;
    const m = w.match(/^\s*#(?:REDIRECT|重定向)\s*\[\[([^\]|#]+)/i);
    if (m) { t = m[1].trim(); continue; }
    return { title: t, wikitext: w };
  }
  return null;
}

// 消歧义页：模板名本身是 disambig/消歧义（不含 hatnote 里的「XX (消歧义)」链接），且没有行政区信息框
const isDisambig = (w) => /\{\{\s*(disambig|消歧义|dab|地名消歧义|Disambiguation)\s*(\||\}\})/i.test(w) && !/\{\{\s*Infobox/i.test(w);

export async function fetchUnit(ad, name, ctxNames, dupe) {
  const f = path.join(OUT, ad + '.json.gz');
  if (fs.existsSync(f) && !FORCE) return 'cached';
  const shortCtx = ctxNames.map((c) => c.replace(/(市|地区|盟|自治州|省|自治区|特别行政区)$/, '')).filter(Boolean);
  const cands = [];
  const withCtx = [...ctxNames, ...shortCtx].map((c) => `${name} (${c})`);
  if (dupe) cands.push(...withCtx, name); else cands.push(name, ...withCtx);
  const tried = [];
  for (const c of [...new Set(cands)]) {
    const r = await resolve(c);
    tried.push(c + (r === undefined ? ':neterr' : r ? '' : ':404'));
    if (!r) continue;
    if (isDisambig(r.wikitext)) { tried[tried.length - 1] += ':disambig'; continue; }
    // 校验：正文要提到上级地名之一
    const head = r.wikitext.slice(0, 20000);
    if (!ctxNames.some((cn) => head.includes(cn) || head.includes(cn.replace(/(市|地区|盟|自治州|省|自治区)$/, '')))) { tried[tried.length - 1] += ':noctx'; continue; }
    fs.writeFileSync(f, zlib.gzipSync(JSON.stringify({ adcode: ad, name, title: r.title, retrieved: new Date().toISOString().slice(0, 10), url: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(r.title.replace(/ /g, '_')), wikitext: r.wikitext })));
    return 'ok ' + r.title;
  }
  fs.writeFileSync(path.join(OUT, ad + '.miss'), tried.join('\n'));
  return 'MISS ' + tried.join(' | ');
}

async function main() {
  const C = loadCounties();
  const jobs = [];
  if (MODE === 'cities' || MODE === 'all') {
    for (const [ad, c] of Object.entries(C.cities)) {
      if (c.kind === 'province') continue; // 台湾
      if (/香港|澳门/.test(c.name)) continue;
      jobs.push([ad, c.name, [c.provName], false]);
    }
  }
  if (MODE === 'muni') { // 只抓四个直辖市的区县（直辖市没有地级层，区县 GDP 对分布影响最大）
    for (const [ad, u] of Object.entries(C.byAdcode)) if (['110000', '120000', '310000', '500000'].includes(String(u.city))) jobs.push([ad, u.name, [u.cityName], true]);
  }
  if (MODE === 'counties' || MODE === 'all') {
    const cnt = {};
    for (const u of Object.values(C.byAdcode)) cnt[u.name] = (cnt[u.name] || 0) + 1;
    for (const [ad, u] of Object.entries(C.byAdcode)) {
      if (C.cities[ad]) continue; // 自身就是地级单位（东莞、直管县等），在 cities 里抓
      if (/香港|澳门|台湾/.test(u.provName)) continue;
      jobs.push([ad, u.name, [u.cityName, u.provName].filter((x, i, a) => a.indexOf(x) === i), cnt[u.name] > 1]);
    }
  }
  console.log('jobs', jobs.length);
  let n = 0;
  for (const [ad, name, ctx, dupe] of jobs) {
    const s = await fetchUnit(ad, name, ctx, dupe);
    n++;
    if (s !== 'cached') console.log(n + '/' + jobs.length, ad, name, s);
  }
  console.log('done');
}
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) main();
