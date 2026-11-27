// science 领域：下载全部原始数据到 raw/science/（已缓存的跳过）。
// 用法: node pipeline/science-fetch.mjs [stage...]   不带参数=全部
import XLSX from 'xlsx';
import { fetchCached, sparql, sleep, rawPath } from './science-util.mjs';
import fs from 'node:fs';

const MOE_PAGE = 'http://www.moe.gov.cn/jyb_xxgk/s5743/s5744/202606/t20260618_1441074.html';
const MOE_XLS = 'http://www.moe.gov.cn/jyb_xxgk/s5743/s5744/202606/W020260618416094865984.xls';


const stages = {
  async moe() {
    await fetchCached(MOE_PAGE, 'moe_list_page.html');
    await fetchCached(MOE_XLS, 'W020260618416094865984.xls', { binary: true });
  },
  // 按中文名在 Wikidata 匹配高校坐标
  async wdUniv() {
    const list = (await import('./science-geo.mjs')).readMoeList();
    const B = 120;
    for (let i = 0; i < list.length; i += B) {
      const names = list.slice(i, i + B).map((u) => u.name);
      const vals = names.flatMap((n) => [`"${n}"@zh`, `"${n}"@zh-cn`, `"${n}"@zh-hans`]).join(' ');
      const q = `SELECT ?name ?item ?coord ?itemLabel ?en WHERE {
  VALUES ?name { ${vals} }
  { ?item rdfs:label ?name } UNION { ?item skos:altLabel ?name }
  ?item wdt:P625 ?coord .
  FILTER NOT EXISTS { ?item wdt:P17 wd:Q865 }
  OPTIONAL { ?item rdfs:label ?en FILTER(lang(?en)='en') }
}`;
      const rows = await sparql(q, `univ-${String(i).padStart(4, '0')}`);
      console.log('wd univ batch', i, rows.length);
    }
  },
  // OSM：全国 amenity=university|college（一次查询）
  async osmUniv() {
    await fetchCached('https://overpass-api.de/api/interpreter', 'osm_univ.json', {
      method: 'POST', wait: 2500, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data: '[out:json][timeout:300];area["ISO3166-1"="CN"][admin_level=2]->.a;nwr["amenity"~"^(university|college)$"]["name"](area.a);out center tags;' }).toString(),
    });
  },
  // Nominatim：只查 Wikidata/OSM 都没定位到所在城市内的学校；1 次/1.2 秒，结果增量缓存
  async nominatim() {
    const G = await import('./science-geo.mjs');
    const L = G.readMoeList(), wd = G.loadWikidataUniv(), osm = G.loadOsmUniv();
    const f = rawPath('nominatim.json');
    const cache = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
    const todo = L.filter((u) => !(u.name in cache) && G.geocodeUniv(u, wd, osm, {}).method === 'cityCentroid');
    // 中科院院属单位里 Wikidata 标签没命中坐标的，用「中国科学院+名称」再查
    const S = await import('./science-sets.mjs');
    const wdHit = new Set();
    for (const f of fs.readdirSync(rawPath('wikidata')).filter((f) => f.startsWith('names-'))) for (const b of JSON.parse(fs.readFileSync(rawPath('wikidata/' + f))).results.bindings) wdHit.add(b.name.value);
    for (const n of S.casNames()) {
      if (S.casVariants(n).some((v) => wdHit.has(v))) continue;
      const q = '中国科学院' + n.replace(/^中国科学院/, '').replace(/（.*?）/g, '');
      if (!(q in cache)) todo.push({ name: q });
    }
    console.log('nominatim todo', todo.length);
    let k = 0;
    for (const u of todo) {
      const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: u.name, countrycodes: 'cn', format: 'jsonv2', limit: '3', 'accept-language': 'zh-CN' });
      for (let t = 0; t < 3; t++) {
        await sleep(1200 * (t + 1));
        try {
          const r = await fetch(url, { headers: { 'User-Agent': 'chinaciv-research/0.1 (one-off geocoding of university list)' } });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          cache[u.name] = (await r.json()).map((x) => ({ lon: x.lon, lat: x.lat, osm_type: x.osm_type, osm_id: x.osm_id, display_name: x.display_name, category: x.category, type: x.type }));
          break;
        } catch (e) { console.warn('  nominatim retry', u.name, e.message); }
      }
      if (++k % 25 === 0) { fs.writeFileSync(f, JSON.stringify(cache)); console.log('  ', k); }
    }
    fs.writeFileSync(f, JSON.stringify(cache));
  },
  // 中科院官网「机构设置」页（院属单位名单）
  async casList() {
    await fetchCached('https://www.cas.cn/zz/', 'cas_zz.html', { headers: { 'User-Agent': 'Mozilla/5.0' } });
  },
  // 中科院 P749/P361 = Q530471 的 Wikidata 条目
  async wdCasTree() {
    await sparql(`SELECT ?item ?zh ?en ?coord ?hq ?prop WHERE {
  VALUES ?prop { wdt:P749 wdt:P361 }
  ?item ?prop wd:Q530471 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P159 ?hqi . ?hqi wdt:P625 ?hq }
  OPTIONAL { ?item rdfs:label ?zh FILTER(lang(?zh)='zh') }
  OPTIONAL { ?item rdfs:label ?en FILTER(lang(?en)='en') }
}`, 'cas');
  },
  // 机构名（中科院院属单位、大科学装置、全国重点实验室依托单位）→ Wikidata 坐标
  async wdNames() {
    const S = await import('./science-sets.mjs');
    const names = [...new Set([...S.casNames().flatMap((n) => S.casVariants(n)), ...(await import('./science-curated.mjs')).FACILITIES.flatMap((f) => f.labels)])];
    console.log('wd names', names.length);
    for (let i = 0; i < names.length; i += 100) {
      const vals = names.slice(i, i + 100).flatMap((n) => [`"${n}"@zh`, `"${n}"@zh-cn`, `"${n}"@zh-hans`]).join(' ');
      const rows = await sparql(`SELECT ?name ?item ?coord ?hq WHERE {
  VALUES ?name { ${vals} }
  { ?item rdfs:label ?name } UNION { ?item skos:altLabel ?name }
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P159 ?hqi . ?hqi wdt:P625 ?hq }
  FILTER(BOUND(?coord) || BOUND(?hq))
}`, `names-${String(i).padStart(4, '0')}`);
      console.log('  batch', i, rows.length);
    }
  },
  // 大科学装置类别查询（望远镜/天文台/加速器/中微子探测器）
  async wdFacClass() {
    await sparql(`SELECT DISTINCT ?item ?zh ?en ?coord ?cls ?clsLabel WHERE {
  VALUES ?cls { wd:Q4213 wd:Q1254933 wd:Q130825 wd:Q583152 }
  ?item wdt:P31/wdt:P279* ?cls ; wdt:P17 wd:Q148 ; wdt:P625 ?coord .
  OPTIONAL { ?item rdfs:label ?zh FILTER(lang(?zh)='zh') }
  OPTIONAL { ?item rdfs:label ?en FILTER(lang(?en)='en') }
  SERVICE wikibase:label { bd:serviceParam wikibase:language 'en'. ?cls rdfs:label ?clsLabel }
}`, 'facilities-class');
  },
  // 维基百科页面（985/211/双一流/国家实验室/全国重点实验室/大科学装置）
  async wiki() {
    for (const [file, page] of [['985工程', '985工程'], ['211工程', '211工程'], ['世界一流大学和一流学科', '世界一流大学和一流学科'], ['国家重大科技基础设施', '国家重大科技基础设施'], ['国家实验室列表', '中华人民共和国国家实验室列表'], ['全国重点实验室', '全国重点实验室']]) {
      await fetchCached(`https://zh.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}&prop=text|revid&format=json&variant=zh-cn&redirects=1`, `wiki/${file}.json`);
    }
  },
  // 软科中国大学排名（BCUR）
  async bcur() {
    for (const y of [2026, 2025]) await fetchCached(`https://www.shanghairanking.cn/api/pub/v1/bcur?bcur_type=11&year=${y}`, `bcur_${y}.json`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  },
  // Nature Index 2026 Research Leaders（中国学术机构）
  async natureIndex() {
    await fetchCached('https://www.nature.com/nature-index/research-leaders/2026/institution/academic/all/countries-China', 'ni_2026_academic.html', { headers: { 'User-Agent': 'Mozilla/5.0' } });
  },
  // 广东省 2025 科技经费投入统计公报 PDF（含附表2 各地市）
  async provRd() {
    await fetchCached('http://stats.gd.gov.cn/attachment/0/629/629283/4976133.pdf', 'prov/gd_2025.pdf', { binary: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  },
  // 国家统计局《2025年全国科技经费投入统计公报》
  async nbsRd() {
    await fetchCached('https://www.stats.gov.cn/sj/zxfb/202610/t20261016_1965512.html', 'nbs_rd2025_bulletin.html', { headers: { 'User-Agent': 'Mozilla/5.0' } });
  },
  // 国家知识产权局《2025年知识产权统计年报》分地区表
  async cnipa() {
    for (const x of ['b/b2', 'b/b5', 'a/a3', 'c/c2']) {
      await fetchCached(`https://www.cnipa.gov.cn/tjxx/jianbao/year2025/${x}.html`, `cnipa/y2025_${x.replace('/', '_')}.html`, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Encoding': 'identity' } });
    }
  },
  // 双一流（第二轮，2022）名单 — 教育部
  async dfc() {
    await fetchCached('http://www.moe.gov.cn/srcsite/A22/s7065/202202/t20220211_598710.html', 'moe_dfc_2022.html', { headers: { 'User-Agent': 'Mozilla/5.0' } });
  },
};

const want = process.argv.slice(2);
for (const [k, f] of Object.entries(stages)) {
  if (want.length && !want.includes(k)) continue;
  console.log('== stage', k);
  await f();
}
