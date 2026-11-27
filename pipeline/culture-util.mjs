// culture 领域共享工具：带缓存的 HTTP 抓取、Wikidata SPARQL、维基百科 API、Wikimedia 浏览量。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../lib/grid.mjs';

export const RAW = path.join(ROOT, 'raw/culture');
fs.mkdirSync(RAW, { recursive: true });
export const UA = 'chinaciv-research/0.1';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const isOffline = () => process.env.CULTURE_OFFLINE === '1';

export function rawPath(name) { return path.join(RAW, name); }
export function haveRaw(name) { return fs.existsSync(rawPath(name)) && fs.statSync(rawPath(name)).size > 0; }
export function readRaw(name, enc = 'utf8') { return fs.readFileSync(rawPath(name), enc); }
export function writeRaw(name, data) {
  const p = rawPath(name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data);
}
export function safeName(s) {
  return crypto.createHash('md5').update(s).digest('hex').slice(0, 12);
}

// 下载并缓存；已存在就直接读缓存。遇到 429/5xx/“too many requests” 指数退避。
export async function fetchCached(url, name, { binary = false, headers = {}, retries = 6, wait = 1200, method = 'GET', body, okEmpty = false } = {}) {
  const p = rawPath(name);
  if (fs.existsSync(p) && (okEmpty || fs.statSync(p).size > 0)) return binary ? fs.readFileSync(p) : fs.readFileSync(p, 'utf8');
  if (isOffline()) throw new Error('offline and not cached: ' + name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  let lastErr;
  for (let k = 0; k < retries; k++) {
    try {
      await sleep(k === 0 ? wait : wait * 2 ** k + Math.random() * 1000);
      const res = await fetch(url, { method, body, headers: { 'User-Agent': UA, ...headers } });
      if (res.status === 404) { fs.writeFileSync(p, ''); return binary ? Buffer.alloc(0) : ''; }
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url.slice(0, 200));
      const buf = Buffer.from(await res.arrayBuffer());
      if (!binary && /^You are making too many requests/i.test(buf.subarray(0, 80).toString())) throw new Error('rate limited');
      fs.writeFileSync(p, buf);
      return binary ? buf : buf.toString('utf8');
    } catch (e) { lastErr = e; console.warn('  retry', k + 1, url.slice(0, 120), e.message); }
  }
  throw lastErr;
}

export async function sparql(query, name) {
  const h = safeName(query).slice(0, 10);
  const file = `wikidata/${name}-${h}.json`;
  const txt = await fetchCached('https://query.wikidata.org/sparql', file, {
    method: 'POST',
    body: new URLSearchParams({ query, format: 'json' }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
    wait: 2500,
  });
  return JSON.parse(txt).results.bindings;
}
export function parsePoint(wkt) {
  const m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(wkt || '');
  return m ? [+m[1], +m[2]] : null;
}
export const qid = (uri) => (uri || '').replace('http://www.wikidata.org/entity/', '');

// 维基百科页面 wikitext（zh）
export async function wikitext(title, lang = 'zh') {
  const url = `https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({
    action: 'parse', page: title, prop: 'wikitext', redirects: '1', format: 'json', formatversion: '2',
  });
  const txt = await fetchCached(url, `wiki/${lang}-${title.replace(/[\\/:*?"<>|]/g, '_')}.json`, { wait: 2500 });
  const j = JSON.parse(txt);
  if (j.error) throw new Error('wiki error ' + title + ' ' + j.error.info);
  return { title: j.parse.title, pageid: j.parse.pageid, revid: j.parse.revid, text: j.parse.wikitext };
}

// 批量查询页面坐标 + wikidata 条目（每批 50 个标题），返回 Map(原标题 → {title, lon, lat, qid})
export async function wikiPageInfo(titles, lang = 'zh', tag = 'info') {
  const out = new Map();
  const uniq = [...new Set(titles.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 50) {
    const batch = uniq.slice(i, i + 50);
    const url = `https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({
      action: 'query', titles: batch.join('|'), prop: 'coordinates|pageprops', ppprop: 'wikibase_item',
      coprimary: 'primary', colimit: '500', redirects: '1', format: 'json', formatversion: '2', converttitles: '1',
    });
    let txt;
    try { txt = await fetchCached(url, `wiki/pageinfo-${tag}-${safeName(batch.join('|'))}.json`, { wait: 2500 }); }
    catch (e) { if (isOffline()) { out.missingBatches = (out.missingBatches || 0) + 1; continue; } throw e; }
    const j = JSON.parse(txt);
    const map = new Map(batch.map((t) => [t, t]));
    // normalized / converted / redirects 链
    const follow = (arr) => { for (const n of arr || []) for (const [orig, cur] of map) if (cur === n.from) map.set(orig, n.to); };
    follow(j.query?.normalized); follow(j.query?.converted); follow(j.query?.redirects);
    const byTitle = new Map((j.query?.pages || []).map((p) => [p.title, p]));
    for (const [orig, cur] of map) {
      const p = byTitle.get(cur);
      if (!p || p.missing) { out.set(orig, null); continue; }
      const c = p.coordinates?.[0];
      out.set(orig, { title: p.title, lon: c ? c.lon : null, lat: c ? c.lat : null, qid: p.pageprops?.wikibase_item || null });
    }
  }
  return out;
}

// Wikimedia REST 浏览量：某条目在 [start,end) 月份内的总浏览量（所有访问方式，user 代理）
export async function pageviews(title, lang = 'zh', start = '2025010100', end = '2025123100') {
  const t = encodeURIComponent(title.replace(/ /g, '_'));
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/${lang}.wikipedia/all-access/user/${t}/monthly/${start}/${end}`;
  // 注：本机用 Node fetch 访问该接口持续 429，curl 正常，故这里用 curl（同样串行 + 间隔 + 缓存）
  const name = `pageviews/${lang}-${start.slice(0, 4)}-${safeName(title)}.json`;
  const p = rawPath(name);
  let txt;
  if (fs.existsSync(p)) txt = fs.readFileSync(p, 'utf8');
  else {
    if (isOffline()) throw new Error('offline and not cached: ' + name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    for (let k = 0; k < 6 && txt === undefined; k++) {
      await sleep(400 * 2 ** k);
      const r = spawnSync('curl', ['-s', '-m', '30', '-A', UA + ' (https://www.mediawiki.org/wiki/User-Agent_policy)', '-w', '\n%{http_code}', url], { encoding: 'utf8' });
      const out = r.stdout || ''; const i = out.lastIndexOf('\n'); const code = +out.slice(i + 1); const body = out.slice(0, i);
      if (code === 200) txt = body; else if (code === 404) txt = '';
      else console.warn('  pageviews retry', k + 1, title, code);
    }
    if (txt === undefined) throw new Error('pageviews failed ' + title);
    fs.writeFileSync(p, txt);
  }
  if (!txt) return 0;
  try { return JSON.parse(txt).items.reduce((s, x) => s + x.views, 0); } catch { return 0; }
}

// 去掉 wikitext 标记，取纯文本
export function stripWiki(s) {
  return (s || '')
    .replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '')
    .replace(/\{\{(?:lang|link-en|le|ill|link-[a-z]+)\|([^|}]*)(?:\|[^}]*)?\}\}/gi, '$1')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'''?/g, '').replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').trim();
}
// 抽取 wikitext 片段中的内链目标
export function wikiLinks(s) {
  const out = [];
  const re = /\[\[([^|\]#]+)(?:#[^|\]]*)?(?:\|([^\]]*))?\]\]/g;
  let m;
  while ((m = re.exec(s || ''))) { if (!/^(File|文件|Image|图像|Category|分类):/i.test(m[1])) out.push({ target: m[1].trim(), text: (m[2] || m[1]).trim() }); }
  return out;
}
