// 信仰领域 · 第 2 步：Wikidata 宗教建筑 + 维基百科名录（重点寺院/宫观、名山、省级宗教构成）
// 输出缓存：raw/religion/wikidata/<class>.json, raw/religion/wiki/*.json, raw/religion/wiki/coords_*.json
// 重复运行时已缓存的文件跳过。
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/religion');
const WD = path.join(RAW, 'wikidata'), WK = path.join(RAW, 'wiki');
fs.mkdirSync(WD, { recursive: true }); fs.mkdirSync(WK, { recursive: true });
const UA = { 'User-Agent': 'chinaciv-research/0.1 (open-data map project)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, opts = {}, tries = 6) {
  let wait = 4000;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(180000) });
      const txt = await res.text();
      if (res.ok) return JSON.parse(txt);
      console.log('  HTTP', res.status, txt.slice(0, 100));
    } catch (e) { console.log('  ERR', e.message); }
    await sleep(wait); wait *= 2;
  }
  throw new Error('failed ' + url.slice(0, 120));
}

// ---------- Wikidata：按根类别分别查（P31 直接或经一层 P279） ----------
export const WD_CLASSES = {
  buddhist_temple: 'Q5393308',
  tibetan_monastery: 'Q54074585',
  vihara: 'Q844619',
  taoist_temple: 'Q1151612',
  chinese_temple: 'Q2680845',
  confucius_temple: 'Q618618',
  mosque: 'Q32815',
  church: 'Q16970',
  cathedral: 'Q2977',
  catholic_cathedral: 'Q56242215',
};
function sparql(root) {
  return `SELECT ?item ?zh ?en ?coord ?sl ?rel ?her ?cls WHERE {
  ?item wdt:P31 ?cls . ?cls wdt:P279? wd:${root} .
  ?item wdt:P17 wd:Q148 ; wdt:P625 ?coord ; wikibase:sitelinks ?sl .
  OPTIONAL { ?item rdfs:label ?zh FILTER(LANG(?zh) = "zh") }
  OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en) = "en") }
  OPTIONAL { ?item wdt:P140 ?rel }
  OPTIONAL { ?item wdt:P1435 ?her }
}`;
}
for (const [k, q] of Object.entries(WD_CLASSES)) {
  const f = path.join(WD, k + '.json');
  if (fs.existsSync(f)) { console.log('wikidata', k, 'cached'); continue; }
  await sleep(3000);
  const j = await getJSON('https://query.wikidata.org/sparql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
    body: 'query=' + encodeURIComponent(sparql(q)),
  });
  fs.writeFileSync(f, JSON.stringify(j));
  console.log('wikidata', k, j.results.bindings.length, 'rows');
}
// 遗产类别标签（P1435 值）
{
  const f = path.join(WD, '_heritage_labels.json');
  if (!fs.existsSync(f)) {
    const ids = new Set();
    for (const k of Object.keys(WD_CLASSES)) for (const b of JSON.parse(fs.readFileSync(path.join(WD, k + '.json'))).results.bindings) if (b.her) ids.add(b.her.value.split('/').pop());
    const vals = [...ids].map((x) => 'wd:' + x).join(' ');
    await sleep(3000);
    const j = await getJSON('https://query.wikidata.org/sparql', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
      body: 'query=' + encodeURIComponent(`SELECT ?h ?zh ?en WHERE { VALUES ?h { ${vals} } OPTIONAL{?h rdfs:label ?zh FILTER(LANG(?zh)="zh")} OPTIONAL{?h rdfs:label ?en FILTER(LANG(?en)="en")} }`),
    });
    fs.writeFileSync(f, JSON.stringify(j));
    console.log('heritage labels', j.results.bindings.length);
  }
}

// ---------- 维基百科页面 ----------
export const WIKI_PAGES = [
  ['zh', '汉族地区佛教全国重点寺院'],
  ['zh', '道教全国重点宫观'],
  ['zh', '四大佛教名山'],
  ['zh', '道教名山'],
  ['zh', '五岳'],
  ['en', 'Religion_in_China'],
];
for (const [lang, t] of WIKI_PAGES) {
  const f = path.join(WK, `${lang}_${t}.json`);
  if (fs.existsSync(f) && fs.statSync(f).size > 1000) continue;
  await sleep(2000);
  const j = await getJSON(`https://${lang}.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(t)}&prop=text|revid&format=json&redirects=1${lang === 'zh' ? '&variant=zh-cn' : ''}`);
  fs.writeFileSync(f, JSON.stringify(j));
  console.log('wiki', lang, t, j.parse ? 'ok' : JSON.stringify(j).slice(0, 100));
}

// 从名录页面抽取条目链接 → 批量取坐标与 wikidata id
function navboxLinks(file, titleIncludes) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const $ = cheerio.load(j.parse.text['*']);
  const nb = $('table.navbox-inner').filter((i, e) => $(e).find('th').first().text().includes(titleIncludes)).first();
  const out = [];
  nb.find('td.navbox-list a').each((i, a) => {
    const href = $(a).attr('href') || '';
    if (!href.startsWith('/wiki/') || href.includes(':')) return;
    out.push({ title: decodeURIComponent(href.slice(6)).replace(/_/g, ' '), text: $(a).text().trim(), group: $(a).closest('tr').find('th').first().text().trim() });
  });
  return out;
}
export const LISTS = {
  hanBuddhistKey: { file: 'zh_汉族地区佛教全国重点寺院.json', navbox: '汉族地区佛教全国重点寺院' },
  taoistKey: { file: 'zh_道教全国重点宫观.json', navbox: '道教全国重点宫观' },
  taoistMountains: { file: 'zh_道教名山.json', navbox: '四大道教名山' },
};
async function coordsFor(titles) {
  const out = {};
  for (let i = 0; i < titles.length; i += 40) {
    const batch = titles.slice(i, i + 40);
    await sleep(1500);
    const j = await getJSON(`https://zh.wikipedia.org/w/api.php?action=query&prop=coordinates|pageprops&ppprop=wikibase_item&redirects=1&format=json&titles=${encodeURIComponent(batch.join('|'))}`);
    const redir = {};
    for (const r of j.query.redirects || []) redir[r.to] = r.from;
    for (const r of j.query.normalized || []) redir[r.to] = redir[r.to] || r.from;
    for (const p of Object.values(j.query.pages)) {
      const from = redir[p.title] || p.title;
      const rec = { page: p.title, missing: 'missing' in p, qid: p.pageprops?.wikibase_item || null, lat: p.coordinates?.[0]?.lat ?? null, lon: p.coordinates?.[0]?.lon ?? null };
      out[from] = rec; out[p.title] = rec;
    }
  }
  return out;
}
for (const [k, L] of Object.entries(LISTS)) {
  const f = path.join(WK, `coords_${k}.json`);
  if (fs.existsSync(f)) continue;
  const links = navboxLinks(path.join(WK, L.file), L.navbox);
  const coords = await coordsFor([...new Set(links.map((l) => l.title))]);
  fs.writeFileSync(f, JSON.stringify({ links, coords }, null, 1));
  console.log('list', k, links.length, 'links,', Object.values(coords).filter((c) => c.lat != null).length, 'with coords');
}
// 名录条目缺坐标的，用 Wikidata P625 补
{
  const f = path.join(WK, 'coords_wikidata_fill.json');
  if (!fs.existsSync(f)) {
    const qids = new Set();
    for (const k of Object.keys(LISTS)) {
      const { coords } = JSON.parse(fs.readFileSync(path.join(WK, `coords_${k}.json`), 'utf8'));
      for (const c of Object.values(coords)) if (c.qid && c.lat == null) qids.add(c.qid);
    }
    const vals = [...qids].map((x) => 'wd:' + x).join(' ');
    await sleep(3000);
    const j = await getJSON('https://query.wikidata.org/sparql', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
      body: 'query=' + encodeURIComponent(`SELECT ?q ?coord ?adm ?admLabel WHERE { VALUES ?q { ${vals} } OPTIONAL { ?q wdt:P625 ?coord } OPTIONAL { ?q wdt:P131 ?adm } SERVICE wikibase:label { bd:serviceParam wikibase:language "zh" } }`),
    });
    fs.writeFileSync(f, JSON.stringify(j));
    console.log('wikidata fill', qids.size, 'qids,', j.results.bindings.filter((b) => b.coord).length, 'coords');
  }
}
// 名山（佛教四大名山、四大道教名山、五岳）——直接按条目名取坐标
{
  const f = path.join(WK, 'coords_mountains.json');
  if (!fs.existsSync(f)) {
    const titles = ['五台山', '峨眉山', '普陀山', '九华山', '武当山', '青城山', '龙虎山', '齐云山', '泰山', '华山', '衡山', '恒山', '嵩山',
      '冈仁波齐峰', '梅里雪山', '阿尼玛卿山'];
    fs.writeFileSync(f, JSON.stringify(await coordsFor(titles), null, 1));
    console.log('mountains ok');
  }
}
// 名山缺坐标的同样用 Wikidata P625 补
{
  const f = path.join(WK, 'coords_wikidata_fill_mountains.json');
  if (!fs.existsSync(f)) {
    const m = JSON.parse(fs.readFileSync(path.join(WK, 'coords_mountains.json'), 'utf8'));
    const vals = [...new Set(Object.values(m).filter((c) => c.qid && c.lat == null).map((c) => 'wd:' + c.qid))].join(' ');
    await sleep(3000);
    const j = await getJSON('https://query.wikidata.org/sparql', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
      body: 'query=' + encodeURIComponent(`SELECT ?q ?coord WHERE { VALUES ?q { ${vals} } ?q wdt:P625 ?coord }`),
    });
    fs.writeFileSync(f, JSON.stringify(j));
    console.log('mountain fill', j.results.bindings.length);
  }
}
