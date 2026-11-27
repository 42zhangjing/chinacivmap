// economy 领域：下载原始数据到 raw/economy/（带缓存，串行 + 间隔 + 退避重试）
// 用法: node pipeline/economy-fetch.mjs [--force]
// 下载内容:
//   1) 中文维基百科「X各地级市/各县市地区生产总值列表」页面（HTML，via MediaWiki parse API）
//   2) 国家统计局 data.stats.gov.cn 分省年度数据（GDP、三次产业、工业增加值、一般公共预算收入）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/economy');
const WIKI = path.join(RAW, 'wiki');
fs.mkdirSync(WIKI, { recursive: true });
const FORCE = process.argv.includes('--force');
const UA = 'chinaciv-research/0.1 (public-data map project)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const WIKI_PAGES = [
  // 地级（含部分省份地级页也有三产结构）
  '广东各地级市地区生产总值列表', '安徽各地级市地区生产总值列表', '江苏各地级市地区生产总值列表', '湖南各市州地区生产总值列表',
  '江西各地级市地区生产总值列表', '陕西各地级市地区生产总值列表', '浙江各地级市地区生产总值列表', '福建各地级市地区生产总值列表',
  '河北各地级市地区生产总值列表', '山东各地级市地区生产总值列表', '辽宁各地级市地区生产总值列表', '贵州各市州地区生产总值列表',
  '黑龙江各地市地区生产总值列表', '河南各地级市地区生产总值列表', '广西各地级市地区生产总值列表', '宁夏各地级市地区生产总值列表',
  '四川各市州地区生产总值列表', '吉林各市州地区生产总值列表', '云南各市州地区生产总值列表', '内蒙古各市盟地区生产总值列表',
  '山西各地级市地区生产总值列表', '新疆各地州市地区生产总值列表', '湖北各市州地区生产总值列表', '甘肃各市州地区生产总值列表',
  '西藏各地市地区生产总值列表', '青海省各市州地区生产总值列表', '海南各市县地区生产总值列表',
  '中华人民共和国主要城市地区生产总值列表', '中國地級市人均地區生產總值列表', '中华人民共和国省级行政区地区生产总值列表',
  '上海市地区生产总值列表', '重庆各区县地区生产总值列表',
  // 县级
  '云南各县市地区生产总值列表', '内蒙古各旗县市区地区生产总值列表', '吉林各县市地区生产总值列表', '四川各县市地区生产总值列表',
  '安徽各县市地区生产总值列表', '山东各县市地区生产总值列表', '山西各县市地区生产总值列表', '广东各县市地区生产总值列表',
  '广西各县市地区生产总值列表', '新疆各县市地区生产总值列表', '江苏各县市地区生产总值列表', '江西各县市地区生产总值列表',
  '河北各县市地区生产总值列表', '河南各县市地区生产总值列表', '浙江各县市地区生产总值列表', '湖北各县市地区生产总值列表',
  '湖南各县市地区生产总值列表', '甘肃各县市地区生产总值列表', '福建各县市地区生产总值列表', '贵州各县市区地区生产总值列表',
  '辽宁各县市地区生产总值列表', '陕西各县市地区生产总值列表', '青海各县市区地区生产总值列表', '黑龙江各县市地区生产总值列表',
];
const EXTRA = (process.env.WIKI_EXTRA || '').split('|').filter(Boolean);

async function get(url, { tries = 6, base = 4000 } = {}) {
  for (let k = 0; k < tries; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' } });
      const t = await r.text();
      if (r.status === 429 || r.status >= 500 || /too many requests/i.test(t.slice(0, 300))) throw new Error('HTTP ' + r.status + ' ' + t.slice(0, 80));
      if (!r.ok) return { status: r.status, text: t };
      return { status: r.status, text: t };
    } catch (e) {
      const w = base * 2 ** k;
      console.warn('  retry', k + 1, e.message, 'wait', w);
      await sleep(w);
    }
  }
  return { status: 0, text: '' };
}

async function fetchWiki(title) {
  const f = path.join(WIKI, title.replace(/[\\/:*?"<>|]/g, '_') + '.json');
  if (fs.existsSync(f) && !FORCE) return 'cached';
  // MediaWiki API (action=parse) 对本机 IP 频繁 429，改抓普通页面视图（zh-cn 变体），表格内容相同
  const url = 'https://zh.wikipedia.org/zh-cn/' + encodeURIComponent(title);
  const { status, text } = await get(url);
  if (status === 404) { fs.writeFileSync(f + '.missing', String(status)); return 'missing'; }
  if (status !== 200 || !text) return 'bad ' + status;
  const revid = (text.match(/"wgRevisionId":(\d+)/) || [])[1];
  const canon = (text.match(/"wgPageName":"([^"]+)"/) || [])[1] || title;
  const m = text.indexOf('<div id="mw-content-text"');
  const html = m >= 0 ? text.slice(m) : text;
  fs.writeFileSync(f, JSON.stringify({ title: canon.replace(/_/g, ' '), revid: revid ? +revid : null, retrieved: new Date().toISOString().slice(0, 10), url: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(canon), html }));
  return 'ok';
}

// ---- 省统计年鉴（官方，2025 年版 = 2024 年数据）----
// 注：data.stats.gov.cn 接口对本机 IP 返回 403（WAF UrlACL）；国家统计年鉴网页版只有表格图片（jpg）。
// 多数省统计局网站从本机 IP 超时或被 WAF 拦截；下列是能访问到的。
export const YEARBOOKS = {
  hubei2025: { prov: '湖北省', kind: 'zip', url: 'http://tjj.hubei.gov.cn/tjsj/sjkscx/tjnj/qstjnj/202601/P020260114553839802144.zip', page: 'https://tjj.hubei.gov.cn/tjsj/sjkscx/tjnj/qstjnj/' },
  guangdong2025: { prov: '广东省', kind: 'zip', url: 'http://stats.gd.gov.cn/attachment/0/630/630201/4810393.zip', page: 'http://stats.gd.gov.cn/gdtjnj/content/post_4810393.html' },
  yunnan2025: { prov: '云南省', kind: 'zip', url: 'https://stats.yn.gov.cn/zwgk/zfxxgk/fdzdgknr/tjsj/tjnj/202605/P020260723540390408353.zip', page: 'https://stats.yn.gov.cn/zwgk/zfxxgk/fdzdgknr/tjsj/tjnj/202605/t20260507_3052633.html' },
  shandong2025: { prov: '山东省', kind: 'files', base: 'http://tjj.shandong.gov.cn/tjnj/nj2025/zk/html/', files: ['02-06.xls', '02-07.xls', '08-06.xls'], page: 'http://tjj.shandong.gov.cn/tjnj/nj2025/indexch.htm' },
};
async function fetchYearbook(id, y) {
  const dir = path.join(RAW, 'yearbook', id); fs.mkdirSync(dir, { recursive: true });
  const dl = async (url, f) => {
    if (fs.existsSync(f) && !FORCE) return 'cached';
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
    if (!r.ok) return 'HTTP ' + r.status;
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); await sleep(1500); return 'ok';
  };
  if (y.kind === 'zip') {
    const f = path.join(dir, id + '.zip');
    const s = await dl(y.url, f); console.log(id, s);
    if (!fs.existsSync(path.join(dir, 'x'))) {
      const { execFileSync } = await import('node:child_process');
      execFileSync('unzip', ['-o', '-q', f, '-d', path.join(dir, 'x')]);
    }
  } else {
    for (const fn of y.files) console.log(id, fn, await dl(y.base + fn, path.join(dir, fn)));
  }
}

async function main() {
  const only = process.argv.find((a) => a.startsWith('--only='));
  const doWiki = !only || only.includes('wiki');
  const doYb = !only || only.includes('yearbook');
  if (doWiki) {
    for (const t of [...WIKI_PAGES, ...EXTRA]) {
      const s = await fetchWiki(t);
      console.log(s.padEnd(8), t);
      if (s !== 'cached') await sleep(3500);
    }
  }
  if (doYb) for (const [id, y] of Object.entries(YEARBOOKS)) await fetchYearbook(id, y);
}
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) main();
