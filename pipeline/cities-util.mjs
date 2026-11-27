// cities 领域共享工具：带缓存的 HTTP 抓取、Wikipedia 解析接口、Wikidata SPARQL。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib/grid.mjs';

export const RAW = path.join(ROOT, 'raw/cities');
fs.mkdirSync(RAW, { recursive: true });
export const UA = 'chinaciv-research/0.1';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function rawPath(name) { return path.join(RAW, name); }
export function haveRaw(name) { return fs.existsSync(rawPath(name)) && fs.statSync(rawPath(name)).size > 0; }
export function readRaw(name, enc = 'utf8') { return fs.readFileSync(rawPath(name), enc); }

export async function fetchCached(url, name, { binary = false, headers = {}, retries = 4, wait = 1500, method = 'GET', body, offline = false } = {}) {
  const p = rawPath(name);
  if (fs.existsSync(p) && fs.statSync(p).size > 0) return binary ? fs.readFileSync(p) : fs.readFileSync(p, 'utf8');
  if (offline) return null;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  let lastErr;
  for (let k = 0; k < retries; k++) {
    try {
      await sleep(wait * (k + 1));
      const res = await fetch(url, { method, body, headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(90000) });
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) { const e = new Error('HTTP ' + res.status + ' ' + url); e.fatal = res.status === 404; throw e; }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(p, buf);
      return binary ? buf : buf.toString('utf8');
    } catch (e) { lastErr = e; console.warn('  retry', k + 1, url.slice(0, 140), e.message); if (e.fatal) break; }
  }
  throw lastErr;
}

// zh.wikipedia 解析后的 HTML（简体变体）
export async function wikiHtml(page, { lang = 'zh', variant = 'zh-cn' } = {}) {
  const file = `wiki/${lang}_${page.replace(/[\/:*?"<>|]/g, '_')}.json`;
  const v = lang === 'zh' ? `&variant=${variant}` : '';
  const txt = await fetchCached(`https://${lang}.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}&prop=text|revid&format=json&redirects=1${v}`, file);
  const j = JSON.parse(txt);
  if (j.error) throw new Error('wiki ' + page + ': ' + j.error.info);
  return { html: j.parse.text['*'], revid: j.parse.revid, title: j.parse.title, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(j.parse.title.replace(/ /g, '_'))}` };
}

export async function sparql(query, name) {
  const h = crypto.createHash('md5').update(query).digest('hex').slice(0, 10);
  const txt = await fetchCached('https://query.wikidata.org/sparql', `wikidata/${name}-${h}.json`, {
    method: 'POST', body: new URLSearchParams({ query, format: 'json' }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' }, wait: 2000,
  });
  return JSON.parse(txt).results.bindings;
}
export function parsePoint(wkt) {
  const m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(wkt || '');
  return m ? [+m[1], +m[2]] : null;
}

// Wikidata P442 用空格分隔的两位一组：440300→"44 03"，110000→"11"，429004→"42 90 04"
export function wdCode(c) { const p = String(c).match(/../g); while (p.length > 1 && p[p.length - 1] === '00') p.pop(); return p.join(' '); }

// 维基百科城市信息框 nickname 字段 → 别称数组（去掉 ref、链接、模板）
export function infoboxNicknames(text) {
  const m = /\n\s*\|\s*nickname\s*=([^\n]*)/.exec(text || '');
  if (!m) return [];
  let v = m[1].replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '').replace(/<br\s*\/?>/g, '、').replace(/\{\{[^{}]*\}\}/g, '').replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/'''?/g, '').replace(/<[^>]+>/g, '');
  // 括号内是另一个别称（「芙蓉城（蓉城）」），按分隔符处理，避免拼接成「芙蓉城蓉城」
  return v.split(/[、，,；;\/／（）()]|\s{1,}|及|或/).map((x) => x.replace(/[「」“”"《》]/g, '').trim()).filter((x) => x && x.length <= 12 && /[\u4e00-\u9fff]/.test(x));
}

// 公司条目信息框的总部字段（location / hq_location_city / hq_location / location_city / 地址）→ 纯文本
export function infoboxHQ(text) {
  for (const f of ['hq_location_city', 'location_city', 'hq_location', 'location', '总部', '總部', '地址']) {
    // 参数分隔符「|」可在行首（常见）或上一行行尾（如「延长石油集团」条目）
    const m = new RegExp('(?:\\n\\s*\\||\\|\\s*\\n)\\s*' + f + '\\s*=([^\\n]*)').exec(text || '');
    if (!m || !m[1].trim()) continue;
    const v = m[1].replace(/\|\s*$/, '').replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '').replace(/<br\s*\/?>/g, ' ').replace(/\{\{flag(icon)?\|[^}]*\}\}/gi, '').replace(/\{\{[^{}]*\}\}/g, '')
      .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/<[^>]+>/g, '').replace(/'''?/g, '').trim();
    if (v) return { field: f, value: v.slice(0, 200) };
  }
  return null;
}
