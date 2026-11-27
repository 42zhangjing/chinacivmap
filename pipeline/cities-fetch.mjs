// cities 领域：下载所有原始数据到 raw/cities（有缓存，可重复运行）。
// 用法: node pipeline/cities-fetch.mjs [stage...]   不带参数=全部
import fs from 'node:fs';
import crypto from 'node:crypto';
import { loadCounties } from '../lib/grid.mjs';
import { wdCode, infoboxNicknames, infoboxHQ, fetchCached, wikiHtml, sparql, sleep, rawPath, haveRaw, readRaw, UA } from './cities-util.mjs';

const stages = process.argv.slice(2);
const want = (s) => !stages.length || stages.includes(s);
const MOZ = { 'User-Agent': 'Mozilla/5.0' };
const C = loadCounties();
const failed = [];
const tryFetch = async (...a) => { try { return await fetchCached(...a); } catch (e) { failed.push(a[0] + ' :: ' + e.message); return null; } };

// 1. Wikidata：地级单位坐标、人口、维基条目
if (want('wikidata')) {
  // Wikidata P442 用空格分隔的两位一组写法：440300→"44 03"，110000→"11"，429004→"42 90 04"
  const codes = Object.keys(C.cities).map((c) => `"${wdCode(c)}"`).join(' ');
  const q = `SELECT ?item ?code ?label ?coord ?pop ?popTime ?zhwiki ?enwiki WHERE {
    VALUES ?code { ${codes} }
    ?item wdt:P442 ?code .
    OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)='zh-hans' || LANG(?label)='zh') }
    OPTIONAL { ?item wdt:P625 ?coord }
    OPTIONAL { ?item p:P1082 ?ps . ?ps ps:P1082 ?pop . OPTIONAL { ?ps pq:P585 ?popTime } }
    OPTIONAL { ?zw schema:about ?item ; schema:isPartOf <https://zh.wikipedia.org/> ; schema:name ?zhwiki }
    OPTIONAL { ?ew schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?enwiki }
  }`;
  const rows = await sparql(q, 'prefectures');
  console.log('wikidata prefecture rows', rows.length);
}

// 2. GeoNames cities15000（CC BY 4.0）
if (want('geonames')) {
  await tryFetch('https://download.geonames.org/export/dump/cities15000.zip', 'geonames/cities15000.zip', { binary: true });
}

// 3. 维基百科页面（列表类）
const WIKI_PAGES = [
  ['zh', '一线城市'], ['zh', '国家级经济技术开发区'], ['zh', '国家高新技术产业开发区'], ['zh', '国家中心城市'], ['zh', '副省级市'],
  ['zh', '国家级新区'], ['zh', '中国自由贸易试验区'], ['zh', '计划单列市'], ['zh', '财富世界500强'],
  ['en', 'List of city nicknames in China'], ['en', 'List of largest Chinese companies'],
];
if (want('wikilists')) {
  for (const [lang, p] of WIKI_PAGES) { try { await wikiHtml(p, { lang }); } catch (e) { failed.push(`${lang}wiki ${p} :: ${e.message}`); } }
}

// 4. 地级单位 + 名片核实所需县级/专题条目的维基百科 wikitext（批量 20 条/请求，抽取信息框「别称」并核实名片）
async function wikitextBatch(titles, tag) {
  const out = {};
  for (let i = 0; i < titles.length; i += 20) {
    const chunk = titles.slice(i, i + 20);
    const name = `citywiki/${tag}_${String(i / 20).padStart(3, '0')}_${crypto.createHash('md5').update(chunk.join('|')).digest('hex').slice(0, 8)}.json`;
    let txt = null;
    for (let k = 0; k < 6 && !txt; k++) {
      txt = await tryFetch(`https://zh.wikipedia.org/w/api.php?action=query&prop=revisions&rvprop=content&rvslots=main&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(chunk.join('|'))}`, name, { wait: 4000 });
      if (txt && !txt.startsWith('{')) { fs.unlinkSync(rawPath(name)); txt = null; }
      if (!txt) await sleep(30000 * (k + 1));
    }
    if (!txt) continue;
    const j = JSON.parse(txt);
    const redir = Object.fromEntries([...(j.query.normalized || []), ...(j.query.redirects || [])].map((r) => [r.to, r.from]));
    for (const p of j.query.pages || []) out[p.title] = { title: p.title, missing: !!p.missing, text: p.revisions?.[0]?.slots?.main?.content || '' };
    // 请求名 → 页面（经过规范化/重定向）
    for (const r of [...(j.query.normalized || []), ...(j.query.redirects || [])]) if (!out[r.from]) out[r.from] = out[r.to] || out[(j.query.redirects || []).find((x) => x.from === r.to)?.to];
  }
  return out;
}
export { wikitextBatch };
if (want('citywiki')) {
  const wd = JSON.parse(fs.readFileSync(fs.readdirSync(rawPath('wikidata')).filter((f) => f.startsWith('prefectures-')).sort((a, b) => fs.statSync(rawPath('wikidata/' + b)).size - fs.statSync(rawPath('wikidata/' + a)).size).map((f) => rawPath('wikidata/' + f))[0], 'utf8')).results.bindings;
  const titles = [...new Set(wd.map((b) => b.zhwiki?.value).filter(Boolean))].sort();
  const got = await wikitextBatch(titles, 'pref');
  console.log('city articles', Object.keys(got).length, '/', titles.length);
  // 名片核实：县级条目 + 备选条目
  const { NICKNAMES } = await import('./cities-curated.mjs');
  const extra = [...new Set(NICKNAMES.flatMap((n) => [n.county, ...(n.alt || [])]).filter(Boolean))].sort();
  const got2 = await wikitextBatch(extra, 'extra');
  console.log('extra articles', Object.keys(got2).length, '/', extra.length);
}

// 5. 先进制造业集群（工信部）
if (want('miit')) {
  await tryFetch('https://www.gov.cn/zhengce/zhengceku/202412/P020241216828680409717.pdf', 'miit/clusters2024.pdf', { binary: true, headers: MOZ });
  await tryFetch('https://www.gov.cn/zhengce/zhengceku/202412/content_6992948.htm', 'miit/clusters2024_notice.html', { headers: MOZ });
  await tryFetch('https://m.thepaper.cn/baijiahao_20988380', 'miit/clusters2022_thepaper.html', { headers: MOZ });
  await tryFetch('https://www.jiemian.com/article/8510792.html', 'miit/clusters2022_jiemian.html', { headers: MOZ });
}

// 6. 城市分级（第一财经·新一线城市研究所 2025；转载全表）
if (want('tier')) {
  await tryFetch('https://www.maigoo.com/news/733623.html', 'tier/maigoo_733623.html', { headers: MOZ });
  await tryFetch('https://www.yicai.com/news/102638963.html', 'tier/yicai_102638963.html', { headers: MOZ });
}

// 7. 财富世界 500 强 2026（财富中文网）
if (want('fortune')) {
  await tryFetch('https://www.fortunechina.com/fortune500/c/2026-07/28/content_475298.htm', 'fortune_global500_2026.html', { headers: MOZ });
}

// 7b. 世界 500 强中国企业总部：Wikidata 按中文名检索 → P159 总部所在地 → 上溯到带 P442 区划码的行政区
if (want('fortunehq')) {
  const cheerio = await import('cheerio');
  const $ = cheerio.load(readRaw('fortune_global500_2026.html'));
  const rows = $('#table1 tbody tr').map((i, tr) => [$(tr).children('td').map((j, td) => $(td).text().trim()).get()]).get().filter((r) => r[4] === '中国');
  const found = {};
  for (const r of rows) {
    const zh = r[1].replace(/（.*$/, '').trim();
    const en = (r[1].match(/（([^)）]+)[)）]/) || [])[1] || '';
    found[r[0]] = { rank: +r[0], name: r[1], zh, en, candidates: [] };
  }
  // 先用一条 SPARQL 按中文标签/别名精确匹配（wbsearchentities 接口共享限流，易 429）
  const variants = (zh) => { const core = zh.replace(/(集团|股份)?有限(责任)?公司$/, ''); return [...new Set([zh, core, core + '集团', zh.replace(/有限(责任)?公司$/, '')])].filter((x) => x.length >= 2); };
  const nameTo = {};
  for (const f of Object.values(found)) for (const v of variants(f.zh)) (nameTo[v] = nameTo[v] || []).push(f.rank);
  const names = Object.keys(nameTo);
  for (let i = 0; i < names.length; i += 120) {
    const vals = names.slice(i, i + 120).flatMap((n) => ['zh', 'zh-hans', 'zh-cn'].map((l) => JSON.stringify(n) + '@' + l)).join(' ');
    const b = await sparql(`SELECT ?name ?item WHERE { VALUES ?name { ${vals} } { ?item rdfs:label ?name } UNION { ?item skos:altLabel ?name } }`, 'fortune_label_' + i);
    for (const x of b) for (const rk of nameTo[x.name.value] || []) found[rk].candidates.push(x.item.value.replace(/^.*\//, ''));
  }
  // 再用已缓存的 wbsearchentities 结果（如有）补充
  for (const f of Object.values(found)) {
    for (const [q, lang] of [[f.zh, 'zh'], [f.zh.replace(/(集团|股份)?有限(责任)?公司$/, ''), 'zh'], [f.en, 'en']]) {
      const name = `wikidata/search_${crypto.createHash('md5').update(lang + q).digest('hex').slice(0, 10)}.json`;
      if (q && haveRaw(name)) { try { for (const x of JSON.parse(readRaw(name)).search || []) f.candidates.push(x.id); } catch {} }
    }
    f.candidates = [...new Set(f.candidates)].slice(0, 12);
  }
  const allIds = [...new Set(Object.values(found).flatMap((f) => f.candidates))];
  const hq = [];
  for (let i = 0; i < allIds.length; i += 150) {
    const vals = allIds.slice(i, i + 150).map((x) => 'wd:' + x).join(' ');
    const b = await sparql(`SELECT ?item ?itemLabel ?hq ?hqLabel ?code ?country WHERE { VALUES ?item { ${vals} } ?item wdt:P159 ?hq . OPTIONAL { ?item wdt:P17 ?country } OPTIONAL { ?hq wdt:P131* ?adm . ?adm wdt:P442 ?code } SERVICE wikibase:label { bd:serviceParam wikibase:language "zh-hans,zh,en". } }`, 'fortune_hq_' + i);
    hq.push(...b);
  }
  fs.writeFileSync(rawPath('fortune_hq_candidates.json'), JSON.stringify({ found, hq }, null, 1));
  console.log('fortune companies', rows.length, 'candidate items', allIds.length, 'hq rows', hq.length);
}

// 7c. 世界 500 强中国企业：zh.wikipedia 公司条目 wikitext（信息框「总部」字段），按公司名的几种写法批量请求
if (want('fortunewiki')) {
  const cheerio = await import('cheerio');
  const $ = cheerio.load(readRaw('fortune_global500_2026.html'));
  const rows = $('#table1 tbody tr').map((i, tr) => [$(tr).children('td').map((j, td) => $(td).text().trim()).get()]).get().filter((r) => r[4] === '中国');
  const titles = new Set();
  for (const r of rows) {
    const zh = r[1].replace(/（.*$/, '').trim();
    const core = zh.replace(/(集团|股份)?有限(责任)?公司$/, '').replace(/[()（）]/g, '');
    for (const t of [zh, core, core + '集团', zh.replace(/有限(责任)?公司$/, '')]) if (t.length >= 2) titles.add(t);
  }
  const ov = JSON.parse(fs.readFileSync(new URL('./cities-fortune-overrides.json', import.meta.url), 'utf8'));
  for (const [k, v] of Object.entries(ov)) if (v.wiki) titles.add(v.wiki);
  const got = await wikitextBatch([...titles].sort(), 'fortune');
  fs.writeFileSync(rawPath('fortune_wiki_map.json'), JSON.stringify(Object.fromEntries(Object.entries(got).filter(([k, v]) => v && !v.missing).map(([k, v]) => [k, v.title]))));
  console.log('fortune wiki titles', titles.size, 'resolved', Object.values(got).filter((v) => v && !v.missing).length);
}

// 7d. 仍无条目的 500 强公司：zh.wikipedia 全文搜索（list=search），取前 3 个结果条目的 wikitext
//     结果写入 raw/cities/fortune_search_map.json：{ 公司名: [条目名...] }（是否采用由 cities.mjs 按名称相近 + 信息框总部判断）
if (want('fortunesearch')) {
  const ff = JSON.parse(readRaw('fortune_hq_candidates.json'));
  const map = JSON.parse(readRaw('fortune_wiki_map.json'));
  const out = {};
  for (const f of Object.values(ff.found)) {
    const core = f.zh.replace(/(集团|股份)?有限(责任)?公司$/, '').replace(/[()（）]/g, '');
    if ([f.zh, core, core + '集团', f.zh.replace(/有限(责任)?公司$/, '')].some((t) => map[t])) continue;
    const name = `citywiki/search_${crypto.createHash('md5').update(core).digest('hex').slice(0, 10)}.json`;
    const txt = await tryFetch(`https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(core)}&srlimit=3&srnamespace=0&format=json&formatversion=2`, name, { wait: 3000 });
    if (!txt) continue;
    out[f.zh] = (JSON.parse(txt).query?.search || []).map((x) => x.title);
  }
  const titles = [...new Set(Object.values(out).flat())].sort();
  const got = await wikitextBatch(titles, 'fortunesearch');
  for (const k of Object.keys(out)) out[k] = out[k].filter((t) => got[t] && !got[t].missing);
  fs.writeFileSync(rawPath('fortune_search_map.json'), JSON.stringify(out, null, 1));
  console.log('fortune search', Object.keys(out).length, 'companies', titles.length, 'titles');
}

// 8. A 股上市公司：深交所（官方含城市）、上交所（官方名单）、北交所，东方财富注册地址补城市
if (want('listed')) {
  await tryFetch('https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1&random=0.5', 'listed/szse_a.xlsx', { binary: true, headers: MOZ });
  for (const [type, tag] of [['1', 'main'], ['8', 'star']]) {
    for (let p = 1; p < 40; p++) {
      const name = `listed/sse_${tag}_p${p}.json`;
      const txt = await tryFetch(`https://query.sse.com.cn/sseQuery/commonQuery.do?STOCK_TYPE=${type}&REG_PROVINCE=&CSRC_CODE=&STOCK_CODE=&sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L&COMPANY_STATUS=2,4,5,7,8&type=inParams&isPagination=true&pageHelp.cacheSize=1&pageHelp.beginPage=${p}&pageHelp.pageSize=100&pageHelp.pageNo=${p}`, name, { headers: { ...MOZ, Referer: 'https://www.sse.com.cn/' }, wait: 1200 });
      if (!txt) break;
      const j = JSON.parse(txt);
      if (p >= j.pageHelp.pageCount) break;
    }
  }
  // 北交所在市股票（东方财富行情列表）
  for (let p = 1; p < 10; p++) {
    const name = `listed/bse_clist_p${p}.json`;
    const txt = await tryFetch(`https://push2.eastmoney.com/api/qt/clist/get?pn=${p}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f12&fs=m:0+t:81+s:2048&fields=f12,f14`, name, { headers: MOZ, wait: 1200 });
    if (!txt) break;
    const j = JSON.parse(txt);
    if (!j.data || p * 100 >= j.data.total) break;
  }
  // 东方财富 F10 公司概况（全部 A 股：注册地址、办公地址）
  for (let p = 1; p < 80; p++) {
    const name = `listed/em_orginfo_p${p}.json`;
    const txt = await tryFetch(`https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=RPT_F10_BASIC_ORGINFO&columns=SECUCODE,SECURITY_NAME_ABBR,PROVINCE,REG_ADDRESS,ADDRESS,TRADE_MARKET&pageSize=500&pageNumber=${p}&sortColumns=SECUCODE&sortTypes=1`, name, { headers: MOZ, wait: 1500 });
    if (!txt) break;
    const j = JSON.parse(txt);
    if (!j.result || p >= j.result.pages) break;
  }
}

// 9. 省会：Wikidata 省级单位 P36（首府）
if (want('capitals')) {
  const provs = [...new Set(Object.values(C.cities).map((c) => c.prov))].map((p) => `"${wdCode(p)}"`).join(' ');
  const b = await sparql(`SELECT ?prov ?code ?cap ?capLabel ?capCode WHERE { VALUES ?code { ${provs} } ?prov wdt:P442 ?code ; wdt:P36 ?cap . OPTIONAL { ?cap wdt:P442 ?capCode } OPTIONAL { ?cap wdt:P131 ?capParent . ?capParent wdt:P442 ?capCode2 } SERVICE wikibase:label { bd:serviceParam wikibase:language "zh-hans,zh". } }`, 'capitals');
  console.log('capitals rows', b.length);
}

// 10. 简繁转换：把信息框别称、人工名片、地名交给 zh.wikipedia 的 parse 接口做 zh-cn / zh-tw / zh-hk 变体转换（一次 POST）
if (want('convert')) {
  const { NICKNAMES } = await import('./cities-curated.mjs');
  const strs = new Set();
  for (const n of NICKNAMES) { strs.add(n.strict || n.nick); strs.add(n.city); if (n.county) strs.add(n.county); }
  for (const f of fs.readdirSync(rawPath('citywiki')).filter((f) => f.startsWith('pref_'))) {
    for (const p of JSON.parse(readRaw('citywiki/' + f)).query.pages || []) {
      const t = p.revisions?.[0]?.slots?.main?.content || '';
      for (const k of infoboxNicknames(t)) strs.add(k);
    }
  }
  for (const f of fs.readdirSync(rawPath('citywiki')).filter((f) => f.startsWith('fortune_'))) {
    for (const p of JSON.parse(readRaw('citywiki/' + f)).query.pages || []) { const h = infoboxHQ(p.revisions?.[0]?.slots?.main?.content || ''); if (h) strs.add(h.value); }
  }
  const list = [...strs].map((x) => x.replace(/[[\]{}|<>=*#\n]/g, ' ').trim()).filter(Boolean);
  const out = { hans: {}, hant: {}, hk: {}, tw: {} };
  for (const [key, variant] of [['hans', 'zh-cn'], ['hant', 'zh-hant'], ['hk', 'zh-hk'], ['tw', 'zh-tw']]) {
    const name = `zhconv_${variant}_${crypto.createHash('md5').update(list.join('\n')).digest('hex').slice(0, 8)}.json`;
    const txt = await tryFetch('https://zh.wikipedia.org/w/api.php', name, { method: 'POST', wait: 4000, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ action: 'parse', format: 'json', contentmodel: 'wikitext', disablelimitreport: '1', variant, uselang: variant, text: list.map((x) => '* ' + x).join('\n') }).toString() });
    if (!txt) continue;
    const cheerio = await import('cheerio');
    const $ = cheerio.load(JSON.parse(txt).parse.text['*']);
    const lis = $('li').map((i, e) => $(e).text().trim()).get();
    if (lis.length !== list.length) { console.warn('convert length mismatch', variant, lis.length, list.length); continue; }
    list.forEach((x, i) => { if (lis[i] !== x) out[key][x] = lis[i]; });
  }
  // 信息框原文整段的转换结果也存下，主脚本拆分后再查
  fs.writeFileSync(rawPath('zhconv.json'), JSON.stringify(out));
  console.log('zhconv', Object.keys(out.hans).length, Object.keys(out.tw).length);
}

fs.writeFileSync(rawPath('fetch_failed.json'), JSON.stringify(failed, null, 1));
console.log('done; failed:', failed.length); failed.forEach((f) => console.log('  ', f));
