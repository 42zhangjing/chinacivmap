// 灾害与气候领域下载器。已缓存的文件跳过；可单独运行，也被 hazards.mjs 调用。
//  node pipeline/hazards-fetch.mjs
// 下载内容（全部写到 raw/hazards/）：
//  1. USGS ComCat FDSN：M≥5、1900 年至今、中国及周边 bbox，按时间段分页 → usgs/*.csv
//  2. NOAA IBTrACS v04r01 西北太平洋（WP）全记录 CSV → ibtracs.WP.list.v04r01.csv
//  3. WorldClim 2.1 10′ 月均温 tavg / 月降水 prec / bioclim → worldclim/*.tif
//  4. JRC/CEMS-GloFAS 全球河流洪水淹没图 RP100（分级版 reclass，3″）中国区瓦片 → jrc_rp100/*.tif
//  5. ChinaHighPM2.5（Wei et al., Zenodo 6398971）年均 1 km 2013 / 2021 → chap/*.nc
//  6. NASA 全球滑坡易发性图（Stanley & Kirschbaum 2017，1 km）→ landslide/*.tif
//  7. GEM Global Active Faults（harmonized geojson）→ gem_active_faults_harmonized.geojson
//  8. Smithsonian GVP 全新世火山（WFS geojson，bbox 过滤）→ gvp_holocene.json
//  9. Wikidata SPARQL：位于中国的地震条目（中文名、时间、震级、坐标）→ wikidata_quakes.json
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROOT } from '../lib/grid.mjs';

export const RAW = path.join(ROOT, 'raw/hazards');
const UA = 'chinaciv-research/0.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { const s = a.join(' '); console.log(s); fs.appendFileSync(path.join(RAW, 'fetch.log'), new Date().toISOString() + ' ' + s + '\n'); };
fs.mkdirSync(RAW, { recursive: true });

async function download(url, file, { minBytes = 100, retries = 4, headers = {} } = {}) {
  if (fs.existsSync(file) && fs.statSync(file).size >= minBytes) return true;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let a = 1; a <= retries; a++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers } });
      if (res.status === 404) { log('404', url); return false; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < minBytes) throw new Error('too small ' + buf.length);
      fs.writeFileSync(file + '.part', buf); fs.renameSync(file + '.part', file);
      log('ok', url, buf.length);
      return true;
    } catch (e) {
      log('retry', a, url, e.message);
      await sleep(3000 * a);
    }
  }
  log('FAILED', url);
  return false;
}

// 1. USGS ComCat
export const QUAKE_BBOX = { minlatitude: 14, maxlatitude: 56, minlongitude: 70, maxlongitude: 138 };
async function fetchUsgs() {
  const dir = path.join(RAW, 'usgs');
  const year = new Date().getUTCFullYear();
  const spans = [[1900, 1950], [1950, 1970], [1970, 1980], [1980, 1990], [1990, 2000], [2000, 2005], [2005, 2010], [2010, 2015], [2015, 2020], [2020, year + 1]];
  for (const [a, b] of spans) {
    const file = path.join(dir, `m5_${a}_${b}.csv`);
    // 最近一段每次都刷新（避免缓存过期）——但只在文件超过 7 天时
    if (fs.existsSync(file) && (b <= year || Date.now() - fs.statSync(file).mtimeMs < 7 * 864e5)) continue;
    if (fs.existsSync(file)) fs.unlinkSync(file);
    const q = new URLSearchParams({ format: 'csv', minmagnitude: '5', orderby: 'time-asc', starttime: `${a}-01-01`, endtime: `${b}-01-01`, limit: '20000', ...Object.fromEntries(Object.entries(QUAKE_BBOX).map(([k, v]) => [k, String(v)])) });
    await download('https://earthquake.usgs.gov/fdsnws/event/1/query?' + q, file, { minBytes: 50 });
    await sleep(1500);
  }
}

// 2. IBTrACS
async function fetchIbtracs() {
  await download('https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/csv/ibtracs.WP.list.v04r01.csv', path.join(RAW, 'ibtracs.WP.list.v04r01.csv'), { minBytes: 1e7 });
}

// 3. WorldClim
async function fetchWorldclim() {
  const dir = path.join(RAW, 'worldclim');
  for (const v of ['tavg', 'prec', 'bio']) {
    const zf = path.join(dir, `wc2.1_10m_${v}.zip`);
    const marker = path.join(dir, v === 'bio' ? 'wc2.1_10m_bio_1.tif' : `wc2.1_10m_${v}_01.tif`);
    if (fs.existsSync(marker)) continue;
    if (await download(`https://geodata.ucdavis.edu/climate/worldclim/2_1/base/wc2.1_10m_${v}.zip`, zf, { minBytes: 1e6 })) {
      execFileSync('unzip', ['-oq', zf, '-d', dir]);
      log('unzipped', zf);
    }
    await sleep(1000);
  }
}

// 4. JRC flood hazard RP100 reclass tiles. 瓦片命名 N<上边纬度>_E<左边经度>，10°×10°
async function fetchJrc() {
  const dir = path.join(RAW, 'jrc_rp100');
  const listFile = path.join(dir, 'listing.html');
  await download('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/RP100/', listFile, { minBytes: 1000 });
  const html = fs.readFileSync(listFile, 'utf8');
  const names = [...new Set([...html.matchAll(/href="(ID\d+_N(\d+)_E(\d+)_RP100_depth_reclass\.tif)"/g)]
    .filter((m) => { const n = +m[2], e = +m[3]; return n >= 20 && n <= 60 && e >= 70 && e <= 130; }).map((m) => m[1]))];
  log('jrc tiles', names.length);
  for (const n of names) {
    const f = path.join(dir, n);
    if (fs.existsSync(f)) continue;
    await download('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/RP100/' + n, f, { minBytes: 1000 });
    await sleep(800);
  }
  // 4b. Spurious_Depths 掩膜（README：标记小河道/DEM 洼地中的可疑深水像素），与 RP100 同名瓦片
  const sdir = path.join(RAW, 'jrc_spurious');
  const slist = path.join(sdir, 'listing.html');
  await download('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/Spurious_Depths/', slist, { minBytes: 1000 });
  const ids = new Set(names.map((n) => n.split('_RP100')[0]));
  const snames = [...new Set([...fs.readFileSync(slist, 'utf8').matchAll(/href="(ID\d+_N\d+_E\d+)_spurious_depth_areas\.tif"/g)].filter((m) => ids.has(m[1])).map((m) => m[1] + '_spurious_depth_areas.tif'))];
  log('jrc spurious tiles', snames.length);
  for (const n of snames) {
    const f = path.join(sdir, n);
    if (fs.existsSync(f)) continue;
    await download('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/Spurious_Depths/' + n, f, { minBytes: 500 });
    await sleep(800);
  }
  await download('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/README.txt', path.join(sdir, 'README.txt'), { minBytes: 100 });
}

// 5. ChinaHighPM2.5 yearly
export const PM_YEARS = [2013, 2021];
async function fetchChap() {
  for (const y of PM_YEARS) {
    const n = `CHAP_PM2.5_Y1K_${y}_V4.nc`;
    await download(`https://zenodo.org/api/records/6398971/files/${n}/content`, path.join(RAW, 'chap', n), { minBytes: 1e6 });
    await sleep(2000);
  }
}

// 6. NASA landslide susceptibility
async function fetchLandslide() {
  await download('https://gpm.nasa.gov/sites/default/files/downloads/global-landslide-susceptibility-map-2-27-23.tif', path.join(RAW, 'landslide', 'global-landslide-susceptibility-map-2-27-23.tif'), { minBytes: 1e6 });
}

// 7. GEM faults
async function fetchFaults() {
  await download('https://raw.githubusercontent.com/GEMScienceTools/gem-global-active-faults/master/geojson/gem_active_faults_harmonized.geojson', path.join(RAW, 'gem_active_faults_harmonized.geojson'), { minBytes: 1e6 });
}

// 8. Smithsonian volcanoes
async function fetchVolcanoes() {
  const url = 'https://webservices.volcano.si.edu/geoserver/GVP-VOTW/ows?service=WFS&version=2.0.0&request=GetFeature&typeName=GVP-VOTW:Smithsonian_VOTW_Holocene_Volcanoes&outputFormat=json';
  await download(url, path.join(RAW, 'gvp_holocene.json'), { minBytes: 1e4 });
}

// 9. Wikidata earthquakes in China / neighbouring
async function fetchWikidata() {
  const file = path.join(RAW, 'wikidata_quakes.json');
  if (fs.existsSync(file)) return;
  const q = `SELECT ?eq ?zh ?en ?time ?mag ?coord ?country WHERE {
    ?eq wdt:P31/wdt:P279* wd:Q7944 .
    ?eq wdt:P17 ?country . VALUES ?country { wd:Q148 wd:Q865 wd:Q8646 wd:Q14773 wd:Q837 wd:Q711 wd:Q232 wd:Q813 wd:Q863 wd:Q884 wd:Q423 wd:Q836 wd:Q881 wd:Q668 wd:Q17 wd:Q159 }
    OPTIONAL { ?eq wdt:P585 ?time } OPTIONAL { ?eq wdt:P580 ?t2 }
    OPTIONAL { ?eq wdt:P2528 ?mag } OPTIONAL { ?eq wdt:P625 ?coord }
    OPTIONAL { ?eq rdfs:label ?zh FILTER(LANG(?zh) IN ("zh","zh-hans","zh-cn")) }
    OPTIONAL { ?eq rdfs:label ?en FILTER(LANG(?en)="en") }
  }`;
  for (let a = 1; a <= 4; a++) {
    try {
      const res = await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      fs.writeFileSync(file, JSON.stringify(j));
      log('ok wikidata quakes', j.results.bindings.length);
      return;
    } catch (e) { log('retry wikidata', a, e.message); await sleep(5000 * a); }
  }
}

export async function fetchAll() {
  await fetchUsgs();
  await fetchIbtracs();
  await fetchWorldclim();
  await fetchJrc();
  await fetchChap();
  await fetchLandslide();
  await fetchFaults();
  await fetchVolcanoes();
  await fetchWikidata();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await fetchAll();
}
