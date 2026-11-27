// census 领域：下载器（带缓存）。只负责把原始文件抓到 raw/census/，解析在 census.mjs。
// 用法: node pipeline/census-fetch.mjs [prov...]
// 来源：
//  1) 国家统计局《中国人口普查年鉴-2020》网络版 xls（省级）
//  2) 各省统计局《XX省人口普查年鉴-2020》网络版（同一套模板，"各地区"表到县/区级）
//  3) 各省第七次全国人口普查公报（人口受教育情况，地市级）HTML
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import iconv from 'iconv-lite';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/census');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function looksOk(file, expect) {
  if (!fs.existsSync(file)) return false;
  const b = fs.readFileSync(file);
  if (b.length < 1500) return false;
  if (b[0] === 0x1f && b[1] === 0x8b) return false; // 未解压的 gzip
  if (expect === 'xls') return b[0] === 0xd0 && b[1] === 0xcf; // OLE2
  if (expect === 'pdf') return b.slice(0, 4).toString() === '%PDF';
  const head = b.slice(0, 6000).toString('utf8');
  return !/云防护|知道创宇|checkhuman|wafblock|403 Forbidden|\$_ts|Temporarily Offline/i.test(head);
}
function curlOnce(url, out, maxTime) {
  try {
    return execFileSync('curl', ['-sL', '--compressed', '-A', UA, '-H', 'Accept-Language: zh-CN,zh;q=0.9', '--max-time', String(maxTime),
      '-o', out, '-w', '%{http_code}', url], { encoding: 'utf8' }).trim();
  } catch { return '000'; }
}
const DEAD = new Set();
const pause = (ms) => execFileSync('node', ['-e', 'setTimeout(()=>{},' + ms + ')']);
// 先直连；直连失败（境外 IP 被拦、超时、WAF）时退回 Internet Archive Wayback Machine 的原始快照（id_ 模式保持原字节）。
// 每个文件旁写一个 .src 记录实际来源 URL。
export function curl(url, out, { maxTime = 45, tries = 2, expect = null } = {}) {
  if (looksOk(out, expect)) return 'cached';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const part = out + '.part';
  const host = new URL(url).host;
  for (let t = 0; t < (DEAD.has(host) ? 0 : tries); t++) {
    const code = curlOnce(url, part, maxTime);
    if (code === '200' && looksOk(part, expect)) { fs.renameSync(part, out); fs.writeFileSync(out + '.src', url + '\n'); return 'ok'; }
    if (code === '404') break;
    if (code === '000' || code === '403' || code === '412') { DEAD.add(host); break; } // 超时/拦截：本次运行不再直连该主机
    pause(1500 * (t + 1));
  }
  const wb = 'https://web.archive.org/web/2026id_/' + url;
  for (let t = 0; t < 2; t++) {
    const code = curlOnce(wb, part, 120);
    if (code === '200' && looksOk(part, expect)) { fs.renameSync(part, out); fs.writeFileSync(out + '.src', wb + '\n'); return 'wayback'; }
    pause(3000 * (t + 1));
  }
  return 'fail';
}

// 省级普查年鉴网络版（与国家年鉴同一模板）
export const YEARBOOKS = {
  nbs: { name: '国家统计局 中国人口普查年鉴-2020', base: 'https://www.stats.gov.cn/sj/pcsj/rkpc/7rp/zk/' },
  320000: { name: '江苏省人口普查年鉴-2020', base: 'https://tj.jiangsu.gov.cn/2020pcnj/zk/' },
  350000: { name: '福建省人口普查年鉴-2020', base: 'https://tjj.fujian.gov.cn/tongjinianjian/rk2020/' },
  370000: { name: '山东省人口普查年鉴-2020', base: 'http://tjj.shandong.gov.cn/pcsj/2020/zk/' },
  510000: { name: '四川省人口普查年鉴-2020', base: 'https://tjj.sc.gov.cn/scstjj/rkpcnew/2020/zk/' },
  220000: { name: '吉林省人口普查年鉴-2020', base: 'https://tjj.jl.gov.cn/tjsj/qwfb/jlsdqcqgrkpcnj/zk/' },
  230000: { name: '黑龙江省人口普查年鉴-2020', base: 'https://tjj.hlj.gov.cn/tjjnianjian/2020rkpc/zk/' },
  130000: { name: '河北省人口普查年鉴-2020', base: 'https://tjj.hebei.gov.cn/extra/col20/rkpc2020/zk/' },
  450000: { name: '广西人口普查年鉴-2020', base: 'http://tjj.gxzf.gov.cn//tjsj/tjsj_ztsj/material/2020%E5%B9%B4%E5%B9%BF%E8%A5%BF%E4%BA%BA%E5%8F%A3%E6%99%AE%E6%9F%A5%E5%B9%B4%E9%89%B4/zk/' },
  110000: { name: '北京市人口普查年鉴-2020', base: 'https://nj.tjj.beijing.gov.cn/tjnj/rkpc-2020/e/' },
  210000: { name: '辽宁省人口普查年鉴-2020', base: 'https://tjj.ln.gov.cn/tjj/tjxx/pcsj/people/pczl/' },
  500000: { name: '重庆市人口普查年鉴-2020', base: 'https://tjj.cq.gov.cn/zwgk_233/tjnj/pc/rkpc/7/' },
  120000: { name: '天津市人口普查年鉴-2020', base: 'https://stats.tj.gov.cn/ztzl_52045/wqhg/rkpchg/zk/' },
  310000: { name: '上海市人口普查年鉴-2020（浏览版）', base: 'https://tjj.sh.gov.cn/tjnj/', index: 'rktjnj2020.htm' },
};

// 需要的表：按标题匹配（不同省份表号可能不同），排除城市/镇/乡村分表
export const WANT = {
  hh: /各地区户数、人口数和性别比$/,
  eth: /各地区分性别、民族的人口$/,
  edu: /各地区分性别、受教育程度的3岁及以上人口$/,
  edu25: /各地区分性别、受教育程度的25岁及以上人口$/,
  edu15: /各地区分性别、受教育程度的15岁及以上人口$/,
  illit: /各地区分性别的15岁及以上文盲人口$/,
  hhsize: /各地区家庭户规模$/,
  age: /各地区分年龄、性别的人口$/,
  ind: /各地区分性别、行业大类的就业人口$/,
  occ: /各地区分性别、职业(中类|大类)的就业人口$/,
};

export function parseLeft(file) {
  const buf = fs.readFileSync(file);
  let s = iconv.decode(buf, 'gbk');
  if (!/各地区/.test(s)) s = buf.toString('utf8');
  const out = [];
  const re = /<a\b[^>]*?href=['"]([^'"]+)['"][^>]*>([^<]*)<\/a>/gi;
  let m;
  while ((m = re.exec(s))) out.push({ href: m[1], title: m[2].replace(/\s+/g, ' ').trim() });
  return out;
}

async function fetchYearbook(key) {
  const yb = YEARBOOKS[key];
  const dir = path.join(RAW, key === 'nbs' ? 'nbs' : 'prov/' + key);
  fs.mkdirSync(dir, { recursive: true });
  const left = path.join(dir, 'left.htm');
  const st = curl(yb.base + (yb.index || 'left.htm'), left);
  if (st === 'fail' || st === 'http404') { console.log(key, 'left.htm', st); return { key, status: 'left-' + st }; }
  const links = parseLeft(left);
  const res = { key, status: 'ok', tables: {} };
  for (const [k, re] of Object.entries(WANT)) {
    // 第一部分(A) 优先，长表(B)用于行业/职业；户数表 A 优先
    const cand = links.filter((l) => re.test(l.title.replace(/^[\d\-a-z]+\s*/i, '')));
    const pick = (k === 'ind' || k === 'occ') ? cand.find((l) => /B/i.test(l.href)) || cand[0] : cand[0];
    if (!pick) { res.tables[k] = 'missing'; continue; }
    const xls = pick.href.replace(/\.(jpg|htm|html|pdf)$/i, '.xls');
    const url = new URL(xls, yb.base).href;
    const out = path.join(dir, k + '.xls');
    const s2 = curl(url, out, { expect: 'xls' });
    res.tables[k] = s2 + ' ' + pick.title + ' ' + url;
    if (s2 !== 'cached') await sleep(1500);
  }
  console.log(JSON.stringify(res));
  return res;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) await main();
async function main() {
if (process.argv.includes('--bulletins')) return;
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const keys = args.length ? args : Object.keys(YEARBOOKS);
const log = [];
for (const k of keys) log.push(await fetchYearbook(k));
const logFile = path.join(RAW, 'fetch-log.json');
let prev = {};
try { prev = JSON.parse(fs.readFileSync(logFile, 'utf8')); } catch {}
for (const r of log) prev[r.key] = { ...r, at: new Date().toISOString() };
fs.writeFileSync(logFile, JSON.stringify(prev, null, 1));
}

// 各省第七次人口普查"人口受教育情况"公报（地市级，个别到县级）。type: html | pdf
export const BULLETINS = {
  420000: { type: 'html', name: '湖北省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'http://tjj.hubei.gov.cn/tjsj/tjgb/pcgb/wnpc/qrp/202105/t20210526_3560295.shtml' },
  430000: { type: 'html', name: '湖南省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tjj.hunan.gov.cn/hntj/wzzl/hnsdqcqgrkpc/qrptzgg/202105/t20210519_19069459.html' },
  640000: { type: 'html', name: '宁夏回族自治区第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tj.nx.gov.cn/tjsj_htr/tjgb_htr/202105/t20210525_2857657.html' },
  210000: { type: 'html', name: '辽宁省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tjj.ln.gov.cn/tjj/tjsj/tjgb/rkpcgb/2023110818025942417/index.shtml' },
  440000: { type: 'pdf', name: '广东省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'http://stats.gd.gov.cn/attachment/0/421/421312/3283433.pdf' },
  410000: { type: 'html', name: '河南省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tjj.henan.gov.cn/2021/05-14/2145061.html' },
  450000: { type: 'html', name: '广西第七次全国人口普查主要数据公报', url: 'http://tjj.gxzf.gov.cn/qta/sjfbjjda/xwfba/t8851171.shtml' },
  340000: { type: 'html', name: '安徽省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'http://tjj.ah.gov.cn/ssah/qwfbjd/tjgb/sjtjgb/145782451.html' },
  150000: { type: 'html', name: '内蒙古自治区第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tj.nmg.gov.cn/tjyw/tjgb/202105/t20210526_1596841.html' },
  140000: { type: 'html', name: '山西省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tjj.shanxi.gov.cn/tjsj/tjgb/202105/t20210526_729372.shtml' },
  460000: { type: 'html', name: '海南省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://stats.hainan.gov.cn/tjj/ywdt/xwfb/202105/t20210512_2977804.html' },
  610000: { type: 'html', name: '陕西省第七次全国人口普查主要数据公报（第五号）', url: 'http://tjj.shaanxi.gov.cn/tjsj/ndsj/tjgb/qs_444/202105/t20210528_2177396.html' },
  630000: { type: 'html', name: '青海省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'http://tjj.qinghai.gov.cn/tjData/surveyBulletin/202107/t20210701_255477.html' },
  500000: { type: 'html', name: '重庆市第七次全国人口普查公报（第五号）——人口受教育情况', url: 'http://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjjd_55469/202105/t20210513_9277592_wap.html' },
  540000: { type: 'html', name: '西藏自治区第七次全国人口普查主要数据公报', url: 'https://tjj.xizang.gov.cn/xxgk/tjxx/tjgb/202105/t20210520_202889.html' },
  510000: { type: 'html', name: '四川省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tjj.sc.gov.cn/scstjj/c112127/2021/5/26/1752f39c03c34307b48df9ed64404f5e.shtml' },
  330000: { type: 'html', name: '浙江省第七次人口普查系列分析之五：受教育状况', url: 'http://tjj.zj.gov.cn/art/2022/7/22/art_1229129214_4956161.html' },
  130000: { type: 'pdf', name: '河北省第七次全国人口普查公报（第五号）——人口受教育情况', url: 'https://tjj.hebei.gov.cn/extra/col20/rkpc2020/zk/html/fu0105.pdf' },
  110000: { type: 'pdf', name: '北京市第七次全国人口普查公报（第四号）——人口受教育情况', url: 'https://tjj.beijing.gov.cn/zt/bjsdqcqgrkpc/qrpbjjd/202105/P020210519369645021537.pdf' },
  120000: { type: 'pdf', name: '天津市2020年第七次全国人口普查主要数据公报（第2号）', url: 'https://stats.tj.gov.cn/ztzl_52045/wqhg/rkpchg/zk/html/fu0102.pdf' },
  650000: { type: 'html', name: '新疆维吾尔自治区第七次全国人口普查公报（第四号）——人口受教育情况', url: 'https://tjj.xinjiang.gov.cn/tjj/tjgn/202106/10b2feb32f2a4f06b7abd622ac53478b.shtml' },
  530000: { type: 'html', name: '云南省第七次全国人口普查主要数据公报', url: 'https://stats.yn.gov.cn/zwgk/zfxxgk/fdzdgknr/tjsj/sjjd/202105/t20210517_1204472.html' },
};
export function fetchBulletins(keys) {
  const out = {};
  for (const k of keys || Object.keys(BULLETINS)) {
    const b = BULLETINS[k];
    const f = path.join(RAW, 'gb', k + '.' + b.type);
    // 旧文件名兼容
    const st = curl(b.url, f, { expect: b.type === 'pdf' ? 'pdf' : null, maxTime: 40 });
    out[k] = st;
    console.log('bulletin', k, st);
    if (st !== 'cached') pause(1500);
  }
  return out;
}
if (isMain && process.argv.includes('--bulletins')) fetchBulletins();
