// economy 领域：下载 2025 年数据到 raw/economy/y2025/（带缓存，串行 + 间隔 + 退避重试）
// 用法: node pipeline/economy-fetch-2025.mjs [--force] [--only=nbs|prov|city|county]
// 下载内容:
//   1) 国家统计局《中华人民共和国2025年国民经济和社会发展统计公报》（2026-02-28）——全国 GDP 对账用
//   2) 聚汇数据（gotohui.com）公开排行榜页面：各省 2025 GDP / 三次产业 / 人均 / 一般公共预算收入；
//      各省「各地级市 GDP 排行榜 2025」「各地级市人均 GDP 排行榜 2025」；各地级市「各区县 GDP 排行榜 2025」。
//      该站汇编各省市统计局公报/统计数据（每条序列标注「数据来源：X省统计局」），是本机 IP 能访问到的
//      唯一覆盖全部地级市的 2025 汇编表（多数省统计局网站从本机 IP 超时或被 WAF 拦截；维基百科各省地级市
//      列表 2026-11-26 仍停在 2023/2024 年）。只抓公开显示的排行表，不登录、不调用会员接口。
// 缓存: raw/economy/y2025/nbs_2025.html, raw/economy/y2025/gotohui/<路径>.html, raw/economy/y2025/manifest.json
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

const OUT = path.join(ROOT, 'raw/economy/y2025');
const GH = path.join(OUT, 'gotohui');
fs.mkdirSync(GH, { recursive: true });
const FORCE = process.argv.includes('--force');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) chinaciv-research/0.1';
const GAP = +(process.env.GAP_MS || 2000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MANIFEST = path.join(OUT, 'manifest.json');
const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {};
const saveManifest = () => fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1));

export const NBS_2025 = 'https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html';
export const GH_BASE = 'https://www.gotohui.com';
import { GH_PROV, GH_MUNI, GH_HAINAN } from './economy-gotohui.mjs';
// 地级排行种类：GDP、人均 GDP、一般公共预算收入、第一/二/三产业增加值
export const GH_CITY_KINDS = ['gdp', 'renjun', 'yshouru', 'diyi', 'dier', 'disan'];
export const fileOf = (p) => path.join(GH, p.replace(/^\//, '').replace(/[\\/:*?"<>|]/g, '_') + '.html');

async function get(url, tries = 5) {
  for (let k = 0; k < tries; k++) {
    try {
      const c = new AbortController(); const tm = setTimeout(() => c.abort(), 30000);
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: c.signal });
      clearTimeout(tm);
      const t = await r.text();
      if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
      return { status: r.status, text: t };
    } catch (e) {
      const w = 4000 * 2 ** k; console.warn('  retry', k + 1, url, e.message, 'wait', w); await sleep(w);
    }
  }
  return { status: 0, text: '' };
}
async function cache(url, f) {
  if (fs.existsSync(f) && !FORCE) return 'cached';
  const { status, text } = await get(url);
  await sleep(GAP);
  if (status !== 200 || !text) return 'bad ' + status;
  fs.writeFileSync(f, text);
  manifest[path.relative(OUT, f).replace(/\\/g, '/')] = { url, retrieved: new Date().toISOString().slice(0, 10) };
  saveManifest();
  return 'ok';
}
const ghPage = async (p) => { const s = await cache(GH_BASE + p, fileOf(p)); if (s !== 'cached') console.log(s.padEnd(8), p); return s; };
// 排行页里的地区链接：gdp.gotohui.com/data-<id>
export function regionLinks(html) {
  return [...html.matchAll(/href="https:\/\/gdp\.gotohui\.com\/data-(\d+)"\s+class="region-link"[^>]*>\s*([^<]+?)\s*</g)].map((m) => ({ id: m[1], name: m[2] }));
}

async function main() {
  if (!ONLY || ONLY === 'nbs') console.log('nbs', await cache(NBS_2025, path.join(OUT, 'nbs_2025.html')));
  if (!ONLY || ONLY === 'prov') for (const k of ['gdp', 'diyi', 'dier', 'disan', 'renjun', 'yshouru']) await ghPage(`/ranking/${k}/province/2025`);
  const cityIds = [];
  if (!ONLY || ONLY === 'city' || ONLY === 'county') {
    for (const pid of Object.keys(GH_PROV)) {
      if (GH_MUNI.includes(pid)) continue;
      for (const k of GH_CITY_KINDS) await ghPage(`/ranking/${k}/city/${pid}/2025`);
      const f = fileOf(`/ranking/gdp/city/${pid}/2025`);
      if (fs.existsSync(f)) cityIds.push(...regionLinks(fs.readFileSync(f, 'utf8')).map((x) => x.id));
      // 海南没有「地级市排行」页（404）：省直辖市县都在「海南各区县排行」里
      if (pid === GH_HAINAN) {
        await ghPage(`/ranking/gdp/county/${pid}/2025`);
        const fh = fileOf(`/ranking/gdp/county/${pid}/2025`);
        if (fs.existsSync(fh)) cityIds.push(...regionLinks(fs.readFileSync(fh, 'utf8')).map((x) => x.id));
      }
    }
  }
  if (!ONLY || ONLY === 'county') {
    for (const id of [...GH_MUNI, ...new Set(cityIds)]) await ghPage(`/ranking/gdp/county/${id}/2025`);
  }
  console.log('done');
}
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) main();
