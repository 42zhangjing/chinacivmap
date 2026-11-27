// culture 领域：下载并缓存全部原始数据（可重复运行；已缓存的不会重复下载）。
//   node pipeline/culture-fetch.mjs
// 输出全部在 raw/culture/ 下。之后运行 node pipeline/culture.mjs 生成图层。
import fs from 'node:fs';
import { XMLParser } from 'fast-xml-parser';
import { RAW, rawPath, haveRaw, readRaw, writeRaw, fetchCached, sparql, wikitext, wikiPageInfo, pageviews, wikiLinks, sleep, UA, safeName } from './culture-util.mjs';
import { parseWikitables } from './culture-wikitable.mjs';

const log = (...a) => console.log('[culture-fetch]', ...a);

// ---------- 1. UNESCO 世界遗产名录 XML ----------
async function unesco() {
  await fetchCached('https://whc.unesco.org/en/list/xml/', 'unesco/whc-list.xml', { wait: 500 });
  log('UNESCO XML ok');
}

// ---------- 2. Wikidata SPARQL ----------
const Q = {
  // 世界遗产（有 P757 世界遗产编号且在中国的条目）
  whs: `SELECT ?i ?whsId ?l ?zhwiki ?enwiki ?coord WHERE {
    ?i wdt:P757 ?whsId; wdt:P17 wd:Q148.
    OPTIONAL { ?i wdt:P625 ?coord }
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
    OPTIONAL { ?zhwiki schema:about ?i; schema:isPartOf <https://zh.wikipedia.org/> }
    OPTIONAL { ?enwiki schema:about ?i; schema:isPartOf <https://en.wikipedia.org/> }
  }`,
  // 世界遗产组成部分（P1435=Q43113623 或 P361 属于某世界遗产），带坐标
  whsParts: `SELECT ?i ?l ?coord ?parentId WHERE {
    ?i wdt:P17 wd:Q148; wdt:P625 ?coord.
    { ?i wdt:P1435 wd:Q43113623 } UNION { ?i wdt:P1435 wd:Q9259 } UNION { ?i wdt:P361 ?p. ?p wdt:P757 [] }
    OPTIONAL { ?i wdt:P361 ?pp. ?pp wdt:P757 ?parentId }
    OPTIONAL { ?i wdt:P757 ?parentId }
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
  }`,
  // 全国重点文物保护单位 Q1188574（含批次限定 P1545 / 起始时间 P580）
  wenbao: `SELECT ?i ?l ?coord ?adm ?admL ?ord ?start ?typeL ?zhwiki WHERE {
    ?i p:P1435 ?st. ?st ps:P1435 wd:Q1188574.
    OPTIONAL { ?st pq:P1545 ?ord }
    OPTIONAL { ?st pq:P580 ?start }
    OPTIONAL { ?i wdt:P625 ?coord }
    OPTIONAL { ?i wdt:P131 ?adm. ?adm rdfs:label ?admL FILTER(lang(?admL)="zh") }
    OPTIONAL { ?i wdt:P31 ?type. ?type rdfs:label ?typeL FILTER(lang(?typeL)="zh") }
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
    OPTIONAL { ?zhwiki schema:about ?i; schema:isPartOf <https://zh.wikipedia.org/> }
  }`,
  // 国保条目的 P361（属于）关系：用于合并 Wikidata 里被拆开的同一保护单位
  wenbaoParts: `SELECT ?i ?p ?pw WHERE { ?i p:P1435/ps:P1435 wd:Q1188574; wdt:P361 ?p.
    OPTIONAL { ?p p:P1435/ps:P1435 ?pw FILTER(?pw = wd:Q1188574) } }`,
  // 5A 景区（P1435 或 P31 = Q6838244）
  a5: `SELECT ?i ?l ?coord ?zhwiki WHERE {
    { ?i wdt:P1435 wd:Q6838244 } UNION { ?i wdt:P31 wd:Q6838244 }
    OPTIONAL { ?i wdt:P625 ?coord }
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
    OPTIONAL { ?zhwiki schema:about ?i; schema:isPartOf <https://zh.wikipedia.org/> }
  }`,
  // 中国境内所有博物馆类条目（带坐标）
  museums: `SELECT DISTINCT ?i ?l ?coord WHERE {
    ?i wdt:P17 wd:Q148; wdt:P31/wdt:P279* wd:Q33506; wdt:P625 ?coord.
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
  }`,
  // 剧院 / 音乐厅 / 歌剧院（Q24354 theatre building, Q1060829 concert hall, Q153562 opera house）
  theatres: `SELECT DISTINCT ?i ?l ?coord WHERE {
    VALUES ?cls { wd:Q24354 wd:Q1060829 wd:Q153562 wd:Q11315 }
    ?i wdt:P17 wd:Q148; wdt:P31/wdt:P279* ?cls; wdt:P625 ?coord.
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
  }`,
  // 年游客量 P1174（中国境内所有条目，含时间限定与参考 URL）
  visitors: `SELECT ?i ?l ?v ?t ?ref ?zhwiki WHERE {
    ?i wdt:P17 wd:Q148; p:P1174 ?s. ?s ps:P1174 ?v.
    OPTIONAL { ?s pq:P585 ?t }
    OPTIONAL { ?s prov:wasDerivedFrom/pr:P854 ?ref }
    OPTIONAL { ?i rdfs:label ?l FILTER(lang(?l)="zh") }
    OPTIONAL { ?zhwiki schema:about ?i; schema:isPartOf <https://zh.wikipedia.org/> }
  }`,
};
async function wikidata() {
  for (const [k, q] of Object.entries(Q)) {
    try { const b = await sparql(q, k); log('wikidata', k, b.length); } catch (e) { log('wikidata FAILED', k, e.message); }
  }
}

// ---------- 3. 维基百科名录页 ----------
export const WIKI_PAGES = ['国家5A级旅游景区', '国家一级博物馆', '国家历史文化名城', '中华人民共和国国家级自然保护区列表',
  '中华人民共和国国家公园', '国家级风景名胜区', '中国历史文化名镇', '中国历史文化名村'];
async function wikiLists() {
  const allTitles = new Set();
  for (const t of WIKI_PAGES) {
    const w = await wikitext(t);
    for (const l of wikiLinks(w.text)) allTitles.add(l.target);
    log('wiki page', t, w.text.length);
  }
  // 所有内链页面的坐标 + wikidata 条目
  const info = await wikiPageInfo([...allTitles], 'zh', 'lists');
  log('wiki link pageinfo', info.size, 'with coords', [...info.values()].filter((x) => x && x.lat != null).length);
}

// ---------- 4. 中国非物质文化遗产网 国家级名录 ----------
async function ihchina() {
  const first = JSON.parse(await fetchCached('https://www.ihchina.cn/getProject.html?p=1&limit=100', 'ihchina/project-p1.json',
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; chinaciv-research/0.1)' }, wait: 1000 }));
  const pages = first.links.total_pages;
  for (let p = 2; p <= pages; p++) {
    await fetchCached(`https://www.ihchina.cn/getProject.html?p=${p}&limit=100`, `ihchina/project-p${p}.json`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; chinaciv-research/0.1)' }, wait: 1200 });
  }
  log('ihchina pages', pages, 'total', first.total);
}

// ---------- 5. OpenStreetMap（Overpass）：博物馆、剧院、保护地 ----------
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const OQ = {
  museums: `[out:json][timeout:600];area["ISO3166-1"="CN"][admin_level=2]->.cn;nwr["tourism"="museum"](area.cn);out center tags;`,
  theatres: `[out:json][timeout:600];area["ISO3166-1"="CN"][admin_level=2]->.cn;(nwr["amenity"="theatre"](area.cn);nwr["amenity"="arts_centre"](area.cn);nwr["amenity"="concert_hall"](area.cn););out center tags;`,
  protected: `[out:json][timeout:900];area["ISO3166-1"="CN"][admin_level=2]->.cn;(nwr["boundary"="national_park"](area.cn);nwr["boundary"="protected_area"](area.cn);nwr["leisure"="nature_reserve"](area.cn););out center tags;`,
  // 国家公园与国家级自然保护区的边界几何（只取关系/闭合路，名称过滤在本地做）
  protectedGeom: `[out:json][timeout:900];area["ISO3166-1"="CN"][admin_level=2]->.cn;(rel["boundary"="national_park"](area.cn);rel["boundary"="protected_area"]["name"~"国家公园|国家级自然保护区"](area.cn);way["boundary"="protected_area"]["name"~"国家公园|国家级自然保护区"](area.cn);rel["leisure"="nature_reserve"]["name"~"国家级自然保护区"](area.cn);way["leisure"="nature_reserve"]["name"~"国家级自然保护区"](area.cn););out geom;`,
};
async function overpass() {
  for (const [k, q] of Object.entries(OQ)) {
    const name = `osm/${k}.json`;
    if (haveRaw(name)) { log('osm cached', k); continue; }
    let ok = false;
    for (let a = 0; a < 5 && !ok; a++) {
      await sleep(3000 * (a + 1));
      try {
        const res = await fetch(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: q }).toString(),
          headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' } });
        if (res.status === 429 || res.status === 504 || res.status >= 500) throw new Error('HTTP ' + res.status);
        const txt = await res.text();
        const j = JSON.parse(txt);
        if (j.remark && /runtime error|timed out/i.test(j.remark)) throw new Error(j.remark.slice(0, 120));
        writeRaw(name, txt); ok = true; log('osm', k, j.elements.length);
      } catch (e) { log('osm retry', k, a + 1, e.message); await sleep(15000 * (a + 1)); }
    }
    if (!ok) log('osm FAILED', k);
  }
}

// ---------- 6. WDPA 中国（公开部分：拉姆萨尔湿地、人与生物圈、自然遗产等） ----------
async function wdpa() {
  const f = 'wdpa/WDPA_WDOECM_Nov2026_Public_CHN_shp.zip';
  try {
    await fetchCached('https://d1gam3xoknrgr2.cloudfront.net/current/WDPA_WDOECM_Nov2026_Public_CHN_shp.zip', f, { binary: true, wait: 500 });
    log('WDPA ok');
  } catch (e) { log('WDPA FAILED', e.message); }
}

// ---------- 7. Wikimedia 浏览量（2025 全年），用于奇观排名 ----------
// 需要先跑 culture.mjs 的候选清单；这里读取 raw/culture/pageview-candidates.json（由 culture.mjs 写出）
async function views() {
  if (!haveRaw('pageview-candidates.json')) { log('no pageview candidates yet; run culture.mjs then re-run fetch'); return; }
  const cand = JSON.parse(readRaw('pageview-candidates.json'));
  let n = 0;
  for (const c of cand) {
    try { if (c.zh) { await pageviews(c.zh, 'zh'); n++; } } catch (e) { log('views fail', c.zh, e.message); }
    try { if (c.en) { await pageviews(c.en, 'en'); n++; } } catch (e) { log('views fail', c.en, e.message); }
  }
  log('pageviews', n);
}

// ---------- 8. 按中文名精确查 Wikidata 坐标（名单由 culture.mjs 写出 raw/culture/label-candidates.json） ----------
async function labels() {
  if (!haveRaw('label-candidates.json')) { log('no label candidates yet; run culture.mjs first'); return; }
  const names = JSON.parse(readRaw('label-candidates.json'));
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  for (let i = 0; i < names.length; i += 150) {
    const batch = names.slice(i, i + 150);
    const vals = batch.flatMap((n) => [`"${esc(n)}"@zh`, `"${esc(n)}"@zh-cn`, `"${esc(n)}"@zh-hans`]).join(' ');
    const q = `SELECT ?name ?i ?c WHERE { VALUES ?l { ${vals} } ?i rdfs:label ?l; wdt:P625 ?c. BIND(STR(?l) AS ?name) }`;
    try { const b = await sparql(q, 'labels'); log('labels batch', i, b.length); } catch (e) { log('labels FAILED', i, e.message); }
  }
}

// ---------- 9. 名录内链条目的 Wikidata 坐标（很多中文条目页面本身没有 {{coord}}） ----------
async function qidcoords() {
  const all = new Set();
  for (const t of WIKI_PAGES) { const w = await wikitext(t); for (const l of wikiLinks(w.text)) all.add(l.target); }
  const info = await wikiPageInfo([...all], 'zh', 'lists');
  const qids = [...new Set([...info.values()].filter((x) => x && x.qid).map((x) => x.qid))].sort();
  for (let i = 0; i < qids.length; i += 300) {
    const vals = qids.slice(i, i + 300).map((q) => 'wd:' + q).join(' ');
    const q = `SELECT ?i ?c WHERE { VALUES ?i { ${vals} } ?i wdt:P625 ?c. }`;
    try { const b = await sparql(q, 'qidcoords'); log('qidcoords batch', i, b.length); } catch (e) { log('qidcoords FAILED', i, e.message); }
  }
}

// ---------- 10. Nominatim（OSM 地名检索）兜底：仍无法定位的保护区/风景区/国家公园 ----------
// 名单 raw/culture/nominatim-candidates.json 由 culture.mjs 写出；遵守 1 次/秒限制，结果按名称缓存
async function nominatim() {
  if (!haveRaw('nominatim-candidates.json')) { log('no nominatim candidates yet'); return; }
  const cand = JSON.parse(readRaw('nominatim-candidates.json'));
  let n = 0;
  for (const c of cand) {
    for (const q of c.queries) {
      const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, countrycodes: 'cn', format: 'jsonv2', limit: '5', 'accept-language': 'zh' });
      const file = `nominatim/${safeName(q)}.json`;
      const txt = await fetchCached(url, file, { wait: 1100 });
      n++;
      try { if (JSON.parse(txt).length) break; } catch { /* 继续下一个写法 */ }
    }
  }
  log('nominatim queries', n);
}

// ---------- 11. UNESCO 中文版名录（官方中文遗产名） ----------
async function unescoZh() {
  // 注：Node fetch 访问该页返回 403（WAF），curl 正常，故用 curl
  const f = 'unesco/whc-list-zh.html';
  if (haveRaw(f)) { log('UNESCO zh list cached'); return; }
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync('curl', ['-s', '-m', '120', '-A', UA, '-o', rawPath(f), '-w', '%{http_code}', 'https://whc.unesco.org/zh/list/'], { encoding: 'utf8' });
  if (r.stdout !== '200') { fs.rmSync(rawPath(f), { force: true }); throw new Error('UNESCO zh HTTP ' + r.stdout); }
  log('UNESCO zh list ok');
}

// ---------- 12. 奇观条目核对：zh 标题 → Wikidata 条目 → P31 类别（英文标签）+ zh/en 条目 + 坐标 ----------
// 名单 raw/culture/enrich-candidates.json 由 culture.mjs 写出：{ zhTitles: [...], qids: [...] }
async function enrich() {
  if (!haveRaw('enrich-candidates.json')) { log('no enrich candidates yet; run culture.mjs first'); return; }
  const { zhTitles, qids } = JSON.parse(readRaw('enrich-candidates.json'));
  const info = await wikiPageInfo(zhTitles, 'zh', 'enrich');
  const all = [...new Set([...qids, ...[...info.values()].filter((x) => x && x.qid).map((x) => x.qid)])].sort();
  for (let i = 0; i < all.length; i += 250) {
    const vals = all.slice(i, i + 250).map((q) => 'wd:' + q).join(' ');
    const q = `SELECT ?i ?cls ?clsEn ?zhwiki ?enwiki ?coord WHERE { VALUES ?i { ${vals} }
      OPTIONAL { ?i wdt:P31 ?cls. OPTIONAL { ?cls rdfs:label ?clsEn FILTER(lang(?clsEn)="en") } }
      OPTIONAL { ?zhwiki schema:about ?i; schema:isPartOf <https://zh.wikipedia.org/> }
      OPTIONAL { ?enwiki schema:about ?i; schema:isPartOf <https://en.wikipedia.org/> }
      OPTIONAL { ?i wdt:P625 ?coord } }`;
    try { const b = await sparql(q, 'enrich'); log('enrich batch', i, b.length); } catch (e) { log('enrich FAILED', i, e.message); }
  }
}

const steps = { unesco, unescoZh, wikidata, wikiLists, ihchina, overpass, wdpa, views, labels, qidcoords, nominatim, enrich };
const only = process.argv.slice(2);
for (const [k, f] of Object.entries(steps)) {
  if (only.length && !only.includes(k)) continue;
  try { await f(); } catch (e) { log('STEP FAILED', k, e.message); }
}
