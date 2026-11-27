// 能源领域：下载并缓存原始数据到 raw/energy/（已有缓存则跳过）。
// 运行顺序：node pipeline/energy-fetch.mjs → node pipeline/energy-osm.mjs（OSM，读 Geofabrik PBF）→ node pipeline/energy.mjs 生成图层。
import fs from 'node:fs';
import path from 'node:path';

const RAW = path.resolve('raw/energy');
fs.mkdirSync(RAW, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'chinaciv-research/0.1 (open-data research script)';

async function fetchToFile(file, url, opts = {}, minSize = 100) {
  const f = path.join(RAW, file);
  if (fs.existsSync(f) && fs.statSync(f).size >= minSize) { console.log('cached', file); return f; }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(300000), ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (res.status === 429 || res.status === 504 || res.status === 503) throw new Error('busy ' + res.status);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(f, buf);
      console.log('saved', file, buf.length);
      return f;
    } catch (e) {
      console.warn('retry', file, e.message);
      await sleep(5000 * (i + 1));
    }
  }
  console.error('FAILED', file, url);
  return null;
}

// 1. WRI Global Power Plant Database v1.3 (CC BY 4.0)
await fetchToFile('gppd.csv', 'https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv', {}, 1e6);

// 2. Ember 中国分省年度发电量 (CC BY 4.0)
await fetchToFile('ember_chn_yearly.csv', 'https://files.ember-energy.org/public-downloads/generation/outputs/release_chn_subnational_generation_yearly.csv', {}, 1e5);

// 2b. 国家统计局《中国统计年鉴2025》表 9-19、9-14（仅提供 JPG 图片；数值人工转录在 nbs/ndsj2025_C09-19_C09-14.csv）
for (const t of ['C09-19', 'C09-14']) await fetchToFile(`nbs/ndsj2025_${t}.jpg`, `https://www.stats.gov.cn/sj/ndsj/2025/html/${t}.jpg`, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 10000);

// 3. USGS OF 00-047 中国含煤区与主要煤矿（公有领域）
for (const n of ['mines', 'coal_bearing', 'sed_basins']) {
  const z = await fetchToFile(`usgs_coal/${n}.zip`, `https://pubs.usgs.gov/of/2000/of00-047/SHP_files/${n}.ZIP`, {}, 1000);
  if (z && !fs.existsSync(path.join(RAW, 'usgs_coal', n, n + '.shp'))) {
    const AdmZip = (await import('adm-zip')).default;
    new AdmZip(z).extractAllTo(path.join(RAW, 'usgs_coal', n), true);
  }
}

// 3b. USGS OFR 2010-1254 Mineral Facilities of Asia and the Pacific 2007（公共领域）：油田/气田点
await fetchToFile('usgs/USGS_ofr2010_1254_table.xlsx', 'https://pubs.usgs.gov/of/2010/1254/USGS_ofr2010_1254_table.xlsx', {}, 1e5);

// 4. OpenStreetMap：由 pipeline/energy-osm.mjs 从 Geofabrik 中国 PBF 抽取（ODbL）。
//    2026-11-26 先试过 Overpass：整国 area 查询在 overpass-api.de / kumi / mail.ru 上全部 504，6°×6° 分块也要约 20 分钟一块，放弃。
//    raw/energy/osm/tiles/ 里留着当时拿到的 3 个分块和跳过占位文件，管线不再使用。

// 5. Wikidata SPARQL（CC0）
const WD = 'https://query.wikidata.org/sparql?format=json&query=';
const sparql = {
  // 装机容量取 SI 归一化值（瓦）
  wd_powerstations_v3: `SELECT ?item ?itemLabel ?enLabel ?coord ?cap ?typeLabel ?start ?service ?statusLabel ?end WHERE {
    ?item wdt:P31/wdt:P279* wd:Q159719; wdt:P17 wd:Q148; wdt:P625 ?coord.
    OPTIONAL { ?item p:P2109/psn:P2109/wikibase:quantityAmount ?cap. }
    OPTIONAL { ?item wdt:P31 ?type. }
    OPTIONAL { ?item wdt:P571 ?start. }
    OPTIONAL { ?item wdt:P729 ?service. }
    OPTIONAL { ?item wdt:P5817 ?status. }
    OPTIONAL { ?item wdt:P576 ?end. }
    OPTIONAL { ?item rdfs:label ?enLabel FILTER(lang(?enLabel)='en') }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "zh-hans,zh,en". } }`,
  wd_oilgasfields: `SELECT ?item ?itemLabel ?enLabel ?coord ?typeLabel WHERE {
    VALUES ?clsName { "oil field"@en "gas field"@en "natural gas field"@en "oil and gas field"@en "petroleum field"@en } ?cls rdfs:label ?clsName.
    ?item wdt:P31 ?cls; wdt:P17 wd:Q148; wdt:P625 ?coord.
    BIND(?cls AS ?type)
    OPTIONAL { ?item rdfs:label ?enLabel FILTER(lang(?enLabel)='en') }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "zh-hans,zh,en". } }`,
  wd_coalmines: `SELECT ?item ?itemLabel ?enLabel ?coord ?typeLabel WHERE {
    VALUES ?clsName { "coal mine"@en "coalfield"@en "coal field"@en } ?cls rdfs:label ?clsName.
    ?item wdt:P31 ?cls; wdt:P17 wd:Q148; wdt:P625 ?coord. BIND(?cls AS ?type)
    OPTIONAL { ?item rdfs:label ?enLabel FILTER(lang(?enLabel)='en') }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "zh-hans,zh,en". } }`,
  // 中国境内所有矿山（Q820477 及子类）+ 产品 P1056 + 状态，在 energy.mjs 里筛出煤/铀
  wd_mines_all: `SELECT ?item ?itemLabel ?enLabel ?coord ?typeLabel ?productLabel ?statusLabel WHERE {
    ?item wdt:P31/wdt:P279* wd:Q820477; wdt:P17 wd:Q148; wdt:P625 ?coord.
    OPTIONAL { ?item wdt:P31 ?type. }
    OPTIONAL { ?item wdt:P1056 ?product. }
    OPTIONAL { ?item wdt:P5817 ?status. }
    OPTIONAL { ?item rdfs:label ?enLabel FILTER(lang(?enLabel)='en') }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "zh-hans,zh,en". } }`,
};
for (const [name, q] of Object.entries(sparql)) {
  await sleep(2000);
  await fetchToFile(name + '.json', WD + encodeURIComponent(q), { headers: { Accept: 'application/sparql-results+json' } }, 50);
}
console.log('fetch done');
