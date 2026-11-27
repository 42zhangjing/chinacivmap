// 农业领域：发现并缓存各省 2025 年国民经济和社会发展统计公报（官方统计局网站）
// 用法: node pipeline/agriculture-bulletins.mjs [discover]
//   discover: 抓各省统计局首页/公报栏目，找「2025年…统计公报」链接，写 raw/agriculture/bulletins/urls.json
//   默认: 按 urls.json（及 BULLETIN_URLS 手工补充）下载正文 HTML 到 raw/agriculture/bulletins/<prov>.html
import fs from 'node:fs';
import path from 'node:path';
import iconv from 'iconv-lite';
import { ROOT } from '../lib/grid.mjs';

const DIR = path.join(ROOT, 'raw/agriculture/bulletins');
fs.mkdirSync(DIR, { recursive: true });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 各省统计局首页（发现入口）
export const STAT_SITES = {
  110000: 'https://tjj.beijing.gov.cn/', 120000: 'https://stats.tj.gov.cn/', 130000: 'https://tjj.hebei.gov.cn/', 140000: 'https://tjj.shanxi.gov.cn/',
  150000: 'https://tj.nmg.gov.cn/', 210000: 'https://tjj.ln.gov.cn/', 220000: 'https://tjj.jl.gov.cn/', 230000: 'https://tjj.hlj.gov.cn/',
  310000: 'https://tjj.sh.gov.cn/', 320000: 'https://tj.jiangsu.gov.cn/', 330000: 'https://tjj.zj.gov.cn/', 340000: 'https://tjj.ah.gov.cn/',
  350000: 'https://tjj.fujian.gov.cn/', 360000: 'https://tjj.jiangxi.gov.cn/', 370000: 'https://tjj.shandong.gov.cn/', 410000: 'https://tjj.henan.gov.cn/',
  420000: 'https://tjj.hubei.gov.cn/', 430000: 'https://tjj.hunan.gov.cn/', 440000: 'https://stats.gd.gov.cn/', 450000: 'http://tjj.gxzf.gov.cn/',
  460000: 'https://stats.hainan.gov.cn/', 500000: 'https://tjj.cq.gov.cn/', 510000: 'https://tjj.sc.gov.cn/', 520000: 'https://stjj.guizhou.gov.cn/',
  530000: 'https://stats.yn.gov.cn/', 540000: 'https://tjj.xizang.gov.cn/', 610000: 'https://tjj.shaanxi.gov.cn/', 620000: 'https://tjj.gansu.gov.cn/',
  630000: 'https://tjj.qinghai.gov.cn/', 640000: 'https://tj.nx.gov.cn/', 650000: 'https://tjj.xinjiang.gov.cn/',
};

export function decode(buf) {
  const head = buf.slice(0, 3000).toString('latin1');
  if (/charset=["']?(gb2312|gbk|gb18030)/i.test(head)) return iconv.decode(buf, 'gbk');
  return buf.toString('utf8');
}
async function get(url) {
  for (let k = 0; k < 3; k++) {
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 25000);
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctl.signal });
      clearTimeout(tm);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return { url: res.url, buf: Buffer.from(await res.arrayBuffer()) };
    } catch (e) { if (k === 2) return { err: e.message }; await sleep(2000 * (k + 1)); }
  }
}
function links(html, base) {
  const out = [];
  const re = /<a\b[^>]*href=['"]([^'"#]+)['"][^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(html))) {
    const title = (m[0].match(/title=['"]([^'"]+)['"]/) || [])[1] || '';
    const text = (m[2].replace(/<[^>]+>/g, '').trim() || title).replace(/\s+/g, '');
    try { out.push({ href: new URL(m[1], base).href, text }); } catch {}
  }
  return out;
}

async function discover() {
  const found = fs.existsSync(path.join(DIR, 'urls.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'urls.json'), 'utf8')) : {};
  for (const [p, site] of Object.entries(STAT_SITES)) {
    if (found[p]?.url) continue;
    const r = await get(site); await sleep(1500);
    if (r.err) { found[p] = { error: 'home ' + r.err }; console.log(p, 'home fail', r.err); continue; }
    const html = decode(r.buf);
    const ls = links(html, r.url);
    let hit = ls.find((l) => /2025年.*(国民经济和社会发展统计公报)/.test(l.text) && !/(市|州|盟|地区|县|区)2025/.test(l.text.replace(/^.{0,4}(省|自治区|市)/, '')));
    if (!hit) {
      // 进公报栏目再找
      const col = ls.find((l) => /^统计公报$|统计公报/.test(l.text) && !/普查/.test(l.text));
      if (col) {
        const r2 = await get(col.href); await sleep(1500);
        if (!r2.err) hit = links(decode(r2.buf), r2.url).find((l) => /2025年.*国民经济和社会发展统计公报/.test(l.text));
      }
    }
    found[p] = hit ? { url: hit.href, text: hit.text } : { error: 'not found on ' + site };
    console.log(p, JSON.stringify(found[p]));
    fs.writeFileSync(path.join(DIR, 'urls.json'), JSON.stringify(found, null, 1));
  }
}

async function fetchAll() {
  const found = JSON.parse(fs.readFileSync(path.join(DIR, 'urls.json'), 'utf8'));
  for (const [p, f] of Object.entries(found)) {
    if (!f.url) continue;
    const file = path.join(DIR, p + '.html');
    if (fs.existsSync(file) && fs.statSync(file).size > 3000) continue;
    const r = await get(f.url); await sleep(1500);
    if (r.err) { console.log(p, 'fail', r.err); continue; }
    fs.writeFileSync(file, r.buf); console.log(p, 'ok', r.buf.length);
  }
}
if (process.argv[1].endsWith('agriculture-bulletins.mjs')) {
  if (process.argv[2] === 'discover') await discover(); else await fetchAll();
}
