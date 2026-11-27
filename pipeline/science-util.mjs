// science 领域共享工具：带缓存的 HTTP 抓取、Wikidata SPARQL。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from '../lib/grid.mjs';

export const RAW = path.join(ROOT, 'raw/science');
fs.mkdirSync(RAW, { recursive: true });
export const UA = 'chinaciv-research/0.1';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function rawPath(name) { return path.join(RAW, name); }
export function haveRaw(name) { return fs.existsSync(rawPath(name)) && fs.statSync(rawPath(name)).size > 0; }
export function readRaw(name, enc = 'utf8') { return fs.readFileSync(rawPath(name), enc); }

// 下载并缓存；已存在就直接读缓存
export async function fetchCached(url, name, { binary = false, headers = {}, retries = 4, wait = 1500, method = 'GET', body } = {}) {
  const p = rawPath(name);
  if (fs.existsSync(p) && fs.statSync(p).size > 0) return binary ? fs.readFileSync(p) : fs.readFileSync(p, 'utf8');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  let lastErr;
  for (let k = 0; k < retries; k++) {
    try {
      await sleep(wait * (k + 1));
      const res = await fetch(url, { method, body, headers: { 'User-Agent': UA, ...headers } });
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(p, buf);
      return binary ? buf : buf.toString('utf8');
    } catch (e) { lastErr = e; console.warn('  retry', k + 1, url.slice(0, 120), e.message); }
  }
  throw lastErr;
}

export async function sparql(query, name) {
  const h = crypto.createHash('md5').update(query).digest('hex').slice(0, 10);
  const file = `wikidata/${name}-${h}.json`;
  const txt = await fetchCached('https://query.wikidata.org/sparql', file, {
    method: 'POST',
    body: new URLSearchParams({ query, format: 'json' }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
    wait: 2000,
  });
  return JSON.parse(txt).results.bindings;
}
export function parsePoint(wkt) {
  const m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(wkt || '');
  return m ? [+m[1], +m[2]] : null;
}
