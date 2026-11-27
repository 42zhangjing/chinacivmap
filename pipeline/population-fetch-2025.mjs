// 人口领域 · 2025 年常住人口补充下载（缓存到 raw/population/y2025/）
// 1) 国家统计局《2025 年国民经济和社会发展统计公报》（年末全国人口）
// 2) 维基百科各省「X省各地级市人口列表」「X各市州人口列表」等（多含历年年末常住人口，引自各市统计公报）
// 3) 维基百科「中华人民共和国各省级行政区人口列表」最新版（近年比较表）
// 维基 API 限流：query+revisions 每批 ≤ 50 个标题，串行，间隔 12 s，遇限流退避 60/120/… s。
// 用法: node pipeline/population-fetch-2025.mjs
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadCounties } from '../lib/grid.mjs';

const OUT = path.join(ROOT, 'raw/population/y2025');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'chinaciv-research/0.1';
const fileOf = (t) => path.join(OUT, `zh_${t}.json`.replace(/[\\/:*?"<>|]/g, '_'));

// ---- 1. 国家统计局 2025 年统计公报 ----
const NBS_URL = 'https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html';
{
  const f = path.join(OUT, 'nbs_tjgb2025.html');
  if (!fs.existsSync(f) || fs.statSync(f).size < 20000) {
    const r = await fetch(NBS_URL, { headers: { 'User-Agent': 'Mozilla/5.0 ' + UA } });
    if (r.ok) fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    console.log('NBS', r.status);
    await sleep(2000);
  }
}

// ---- 2/3. 维基百科 ----
async function batch(titles) {
  const u = 'https://zh.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content|timestamp|ids', rvslots: 'main', titles: titles.join('|'), redirects: '1', format: 'json', formatversion: '2' });
  for (let i = 0; i < 8; i++) {
    try {
      const res = await fetch(u, { headers: { 'User-Agent': UA } });
      const txt = await res.text();
      if (res.status === 429 || /too many requests/i.test(txt.slice(0, 200))) throw new Error('rate limited');
      const j = JSON.parse(txt);
      const back = {};
      for (const t of titles) back[t] = t;
      for (const n of j.query.normalized || []) back[n.to] = back[n.from] ?? n.from;
      for (const r of j.query.redirects || []) back[r.to] = back[r.from] ?? r.from;
      const reqOf = {}; // 目标标题 → 所有请求标题
      for (const t of titles) { let x = t; const seen = new Set(); while (!seen.has(x)) { seen.add(x); const n = (j.query.normalized || []).find((n) => n.from === x) || (j.query.redirects || []).find((r) => r.from === x); if (!n) break; x = n.to; } (reqOf[x] ??= []).push(t); }
      for (const p of j.query.pages) {
        for (const req of reqOf[p.title] || [back[p.title] ?? p.title]) {
          if (p.missing || !p.revisions) { fs.writeFileSync(fileOf(req), JSON.stringify({ missing: true, title: p.title })); continue; }
          const rv = p.revisions[0];
          fs.writeFileSync(fileOf(req), JSON.stringify({ title: p.title, revid: rv.revid, timestamp: rv.timestamp, wikitext: rv.slots.main.content }));
        }
      }
      await sleep(12000);
      return true;
    } catch (e) {
      console.warn('retry', i, titles[0], e.message);
      await sleep(60000 * (i + 1));
    }
  }
  console.warn('FAILED batch', titles[0]);
  return false;
}

const C = loadCounties();
const provNames = new Set();
for (const u of Object.values(C.byAdcode)) if (!/台湾|香港|澳门/.test(u.provName)) provNames.add(u.provName);
const SUFFIX = ['各地级市人口列表', '各市州人口列表', '各地市人口列表', '各盟市人口列表', '各地州市人口列表', '各市县人口列表', '各市人口列表', '各区县人口列表', '各区人口列表'];
const want = new Set(['中华人民共和国各省级行政区人口列表']);
for (const p of provNames) {
  const short = p.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区)$/, '');
  for (const s of SUFFIX) { want.add(p + s); want.add(short + s); }
}
// 维基 GDP 列表（部分含常住人口、人均 GDP 列）
for (const t of ['广东各地级市地区生产总值列表', '江苏各地级市地区生产总值列表', '浙江各地级市地区生产总值列表', '山东各地级市地区生产总值列表', '河南各地级市地区生产总值列表', '四川各市州地区生产总值列表', '湖北各市州地区生产总值列表', '湖南各市州地区生产总值列表', '河北各地级市地区生产总值列表', '安徽各地级市地区生产总值列表', '福建各地级市地区生产总值列表', '江西各地级市地区生产总值列表', '广西各地级市地区生产总值列表', '云南各市州地区生产总值列表', '贵州各市州地区生产总值列表', '陕西各地级市地区生产总值列表', '山西各地级市地区生产总值列表', '辽宁各地级市地区生产总值列表', '吉林各市州地区生产总值列表', '黑龙江各地市地区生产总值列表', '内蒙古各市盟地区生产总值列表', '新疆各地州市地区生产总值列表', '甘肃各市州地区生产总值列表', '青海省各市州地区生产总值列表', '宁夏各地级市地区生产总值列表', '西藏各地市地区生产总值列表', '海南各市县地区生产总值列表', '重庆各区县地区生产总值列表']) want.add(t);
const todo = [...want].filter((t) => !fs.existsSync(fileOf(t)));
console.log('to fetch', todo.length);
for (let i = 0; i < todo.length; i += 50) await batch(todo.slice(i, i + 50));
const got = [...want].filter((t) => { try { return !JSON.parse(fs.readFileSync(fileOf(t), 'utf8')).missing; } catch { return false; } });
console.log('existing pages', got.length, got.join(' '));
