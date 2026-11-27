// 人口领域 · 维基百科补充下载（省级、地级条目信息框里的最新常住人口）
// 维基 API 对频繁请求返回 "You are making too many requests"（本机 IP 与其他领域共用），
// 所以用 query+revisions 每次批量 25 个标题，串行、间隔 10 s、遇限流退避 30/60/90… s。
// 每个页面的首段（第一个 == 标题之前）按 zh_<标题>_s0.json 缓存，格式 {parse:{title, wikitext:{'*'}}}。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadCounties } from '../lib/grid.mjs';

const WIKI = path.join(ROOT, 'raw/population/wiki');
fs.mkdirSync(WIKI, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'chinaciv-research/0.1';
const fileOf = (t) => path.join(WIKI, `zh_${t}_s0.json`.replace(/[\\/:*?"<>|]/g, '_'));

async function batch(titles) {
  const u = 'https://zh.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: titles.join('|'), redirects: '1', format: 'json', formatversion: '2' });
  for (let i = 0; i < 8; i++) {
    try {
      const res = await fetch(u, { headers: { 'User-Agent': UA } });
      const txt = await res.text();
      if (res.status === 429 || /too many requests/i.test(txt.slice(0, 200))) throw new Error('rate limited');
      const j = JSON.parse(txt);
      const back = {}; // 目标标题 → 请求标题
      for (const t of titles) back[t] = t;
      for (const n of j.query.normalized || []) back[n.to] = back[n.from] ?? n.from;
      for (const r of j.query.redirects || []) back[r.to] = back[r.from] ?? r.from;
      for (const p of j.query.pages) {
        const req = back[p.title] ?? p.title;
        if (p.missing || !p.revisions) { fs.writeFileSync(fileOf(req), JSON.stringify({ error: 'missing', title: p.title })); continue; }
        const content = p.revisions[0].slots.main.content;
        const s0 = content.split(/\n==[^=]/)[0];
        fs.writeFileSync(fileOf(req), JSON.stringify({ parse: { title: p.title, wikitext: { '*': s0 } } }));
      }
      await sleep(10000);
      return true;
    } catch (e) {
      console.warn('retry', i, titles[0], e.message);
      await sleep(30000 * (i + 1));
    }
  }
  console.warn('FAILED batch', titles[0]);
  return false;
}

const C = loadCounties();
const want = new Set();
for (const u of Object.values(C.byAdcode)) if (!/台湾|香港|澳门/.test(u.provName)) want.add(u.provName);
for (const c of Object.values(C.cities)) if (c.kind === 'prefecture' || c.kind === 'direct-county') want.add(c.name);
let todo = [...want].filter((t) => !fs.existsSync(fileOf(t)));
console.log('to fetch', todo.length);
for (let i = 0; i < todo.length; i += 25) await batch(todo.slice(i, i + 25));
// 消歧义页：改用 “名字 (省)”
const dis = [];
for (const c of Object.values(C.cities)) {
  if (c.kind !== 'prefecture' && c.kind !== 'direct-county') continue;
  const f = fileOf(c.name); if (!fs.existsSync(f)) continue;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const w = j.parse?.wikitext['*'] || '';
  if (!j.parse || /\{\{(disambig|消歧义|dab)/i.test(w) || !/(population_total|人口\s*=)/.test(w)) { const t = `${c.name} (${c.provName})`; if (!fs.existsSync(fileOf(t))) dis.push(t); }
}
console.log('disambiguation retries', dis.length);
for (let i = 0; i < dis.length; i += 25) await batch(dis.slice(i, i + 25));
console.log('done');
