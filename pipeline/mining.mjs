// 非能源矿产图层 mining：矿山/矿床点 + 每格按矿种计数 + 《文明》资源建议 + 省级储量/原盐产量
// 用法: node pipeline/mining.mjs   （从 raw/mining 缓存重建；缓存缺失时自动下载）
// 来源与方法见 sources/mining.md
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import XLSX from 'xlsx';
import AdmZip from 'adm-zip';
import * as cheerio from 'cheerio';
import { ROOT, loadGrid, loadCounties, hexOfLonLat, writeLayer, roundArr } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/mining');
fs.mkdirSync(RAW, { recursive: true });
const TODAY = new Date().toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'chinaciv-research/0.1';

// ---------------------------------------------------------------- 下载（带缓存）
async function fetchRetry(url, opts = {}, tries = 4) {
  for (let k = 0; k < tries; k++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      console.warn('HTTP', r.status, url.slice(0, 120));
      if (![429, 500, 502, 503, 504].includes(r.status)) { const e = new Error('HTTP ' + r.status); e.fatal = true; throw e; }
    } catch (e) { if (e.fatal) throw e; console.warn('fetch error', e.message); }
    await sleep(5000 * (k + 1));
  }
  throw new Error('failed: ' + url);
}
async function ensure(file, url, opts) {
  const f = path.join(RAW, file);
  if (fs.existsSync(f) && fs.statSync(f).size > 0) return f;
  console.log('download', url.slice(0, 120));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, await fetchRetry(url, opts));
  await sleep(1500);
  return f;
}
async function ensureZip(zipName, url, dir) {
  const z = await ensure(zipName, url);
  const d = path.join(RAW, dir);
  if (!fs.existsSync(d)) new AdmZip(z).extractAllTo(d, true);
  return d;
}
async function overpass(file, q) {
  const f = path.join(RAW, file);
  if (fs.existsSync(f) && fs.statSync(f).size > 100) return JSON.parse(fs.readFileSync(f, 'utf8'));
  await sleep(2500);
  const buf = await fetchRetry('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) });
  fs.writeFileSync(f, buf);
  return JSON.parse(buf.toString('utf8'));
}
async function sparql(file, q) {
  const f = path.join(RAW, file);
  if (fs.existsSync(f) && fs.statSync(f).size > 1000) return JSON.parse(fs.readFileSync(f, 'utf8'));
  await sleep(1500);
  const buf = await fetchRetry('https://query.wikidata.org/sparql?query=' + encodeURIComponent(q), { headers: { Accept: 'application/sparql-results+json' } });
  fs.writeFileSync(f, buf);
  return JSON.parse(buf.toString('utf8'));
}
const readCsv = (f, enc = 'utf8') => Papa.parse(fs.readFileSync(f, enc === 'latin1' ? 'latin1' : 'utf8'), { header: true, skipEmptyLines: true }).data;
const num = (v) => { if (v == null) return null; const x = parseFloat(String(v).replace(/,/g, '')); return Number.isFinite(x) ? x : null; };

// ---------------------------------------------------------------- 矿种归一
// 细分矿种 group → 中文名、大类 cat、《文明》资源
const GROUPS = {
  iron: ['铁', 'iron'], manganese: ['锰', 'ferroalloy'], chromium: ['铬', 'ferroalloy'], vanadium: ['钒', 'ferroalloy'],
  titanium: ['钛', 'ferroalloy'], nickelCobalt: ['镍钴', 'ferroalloy'], molybdenum: ['钼', 'ferroalloy'],
  copper: ['铜', 'copper'], leadZinc: ['铅锌', 'leadZinc'], aluminium: ['铝土/铝', 'aluminium'],
  tungsten: ['钨', 'tungsten'], tin: ['锡', 'tin'], antimony: ['锑', 'antimony'], mercury: ['汞', 'otherMetals'],
  rareMetals: ['稀有分散金属(铋镓锗铟铌钽铍锆锶等)', 'otherMetals'], uranium: ['铀', 'otherMetals'], pgm: ['铂族', 'otherMetals'],
  gold: ['金', 'gold'], silver: ['银', 'silver'], rareEarth: ['稀土', 'rareEarth'], lithium: ['锂', 'lithium'],
  phosphate: ['磷', 'fertilizer'], potash: ['钾盐', 'fertilizer'], salt: ['盐', 'salt'], boron: ['硼', 'industrial'],
  fluorite: ['萤石', 'industrial'], graphite: ['石墨', 'industrial'], magnesite: ['菱镁/镁', 'industrial'], barite: ['重晶石', 'industrial'],
  clay: ['高岭土/黏土', 'industrial'], gypsum: ['石膏', 'industrial'], talc: ['滑石', 'industrial'], asbestos: ['石棉', 'industrial'],
  sulfur: ['硫/硫铁矿', 'industrial'], silica: ['硅/石英', 'industrial'], industrialOther: ['其他非金属', 'industrial'],
  gem: ['玉石/宝石/印石', 'gem'], marble: ['大理石', 'gem'], stone: ['石料/砂石', 'stone'],
};
const CATS = {
  iron: '铁矿', copper: '铜矿', aluminium: '铝土矿/铝', leadZinc: '铅锌矿', tin: '锡矿', tungsten: '钨矿', antimony: '锑矿',
  ferroalloy: '铁合金金属(锰铬钒钛镍钴钼)', rareEarth: '稀土', lithium: '锂', gold: '金矿', silver: '银矿',
  otherMetals: '其他金属(汞铂族铀稀散)', fertilizer: '磷钾(化肥矿)', salt: '盐', industrial: '非金属工业矿物', gem: '玉石/宝石/大理石', stone: '石料(采石场)',
};
// 《文明》资源：code → [中文, 类型, 来自哪些 group]
const CIV = {
  iron: ['铁', 'strategic', ['iron']], aluminum: ['铝', 'strategic', ['aluminium']], uranium: ['铀', 'strategic', ['uranium']],
  rare_earth: ['稀土', 'strategic', ['rareEarth']], lithium: ['锂', 'strategic', ['lithium']], tungsten: ['钨', 'strategic', ['tungsten']],
  antimony: ['锑', 'strategic', ['antimony']], alloy_metals: ['合金金属', 'strategic', ['manganese', 'chromium', 'vanadium', 'titanium', 'nickelCobalt', 'molybdenum']],
  rare_metals: ['稀散金属', 'strategic', ['rareMetals']],
  copper: ['铜', 'bonus', ['copper']], lead_zinc: ['铅锌', 'bonus', ['leadZinc']], tin: ['锡', 'bonus', ['tin']],
  gold: ['黄金', 'luxury', ['gold']], silver: ['白银', 'luxury', ['silver', 'pgm']], mercury: ['汞', 'luxury', ['mercury']],
  jade: ['玉石', 'luxury', ['gem']], marble: ['大理石', 'luxury', ['marble']], salt: ['盐', 'luxury', ['salt']], gypsum: ['石膏', 'luxury', ['gypsum']],
  fertilizer: ['磷钾', 'bonus', ['phosphate', 'potash']],
  industrial_minerals: ['非金属矿', 'bonus', ['boron', 'fluorite', 'graphite', 'magnesite', 'barite', 'clay', 'talc', 'asbestos', 'sulfur', 'silica', 'industrialOther']],
  stone: ['石料', 'bonus', ['stone']],
};
const GROUP2CIV = {};
for (const [code, [, , gs]] of Object.entries(CIV)) for (const g of gs) GROUP2CIV[g] = code;
const CIV_W = { strategic: 1.3, luxury: 1.15, bonus: 1 };

const RULES = [
  [/coal|lignite|petroleum|crude oil|\boil\b|natural gas|\bgas\b|oil shale|bitumen|peat/, 'energy'],
  [/iron and steel|crude steel|raw steel|ferroalloy|pig iron/, 'steelPlant'],
  [/rare.?earth|\bree\b|monazite|bastn|xenotime|lanthan|cerium|yttri|neodym/, 'rareEarth'],
  [/lithium|spodumene|lepidolite|petalite/, 'lithium'],
  [/uranium/, 'uranium'],
  [/tungsten|wolfram|scheelite|\bwo3\b/, 'tungsten'],
  [/molybd/, 'molybdenum'],
  [/antimon|stibnite/, 'antimony'],
  [/mercury|cinnabar/, 'mercury'],
  [/\btin\b|cassiterite/, 'tin'],
  [/bauxite|alumin|\bal\b/, 'aluminium'],
  [/mangan/, 'manganese'], [/chrom/, 'chromium'], [/vanad/, 'vanadium'], [/titan|ilmenite|rutile/, 'titanium'],
  [/nickel|cobalt/, 'nickelCobalt'],
  [/platinum|palladium|\bpge\b|\bpgm\b|rhodium|osmium|iridium/, 'pgm'],
  [/copper|\bcu\b/, 'copper'],
  [/\blead\b|\bzinc\b|\bpb\b|\bzn\b|sphalerite|galena/, 'leadZinc'],
  [/\bgold\b|\bau\b/, 'gold'], [/silver|\bag\b/, 'silver'],
  [/bismuth|gallium|germanium|indium|cadmium|selenium|tellurium|strontium|zircon|niobium|tantalum|beryl|rubidium|cesium|caesium|hafnium|rhenium|thallium/, 'rareMetals'],
  [/\biron\b|iron ore|magnetite|hematite|siderite|limonite|\bfe\b/, 'iron'],
  [/potash|potassium|sylvite|carnallite|\bk2o\b/, 'potash'],
  [/phosph|apatite|\bp2o5\b|^p$/, 'phosphate'],
  [/\bsalt\b|halite|sodium chloride|brine/, 'salt'],
  [/boron|borate|borax/, 'boron'],
  [/fluor/, 'fluorite'], [/graphite/, 'graphite'], [/magnesite|magnesium/, 'magnesite'], [/barite|barium/, 'barite'],
  [/kaolin|clay|bentonite|attapulgite/, 'clay'], [/gypsum|anhydrite/, 'gypsum'], [/talc/, 'talc'], [/asbestos/, 'asbestos'],
  [/sulfur|sulphur|pyrite/, 'sulfur'], [/silicon|silica|quartz sand|quartzite/, 'silica'],
  [/diamond|jade|nephrite|jadeite|gem|turquoise|agate|crystal|ruby|sapphire|emerald/, 'gem'],
  [/marble/, 'marble'],
  [/limestone|granite|dimension|aggregate|\bsand\b|gravel|dolomite|basalt|cement|\bstone\b|construction/, 'stone'],
  [/wollastonite|zeolite|diatom|mica|feldspar|sodium sulfate|mirabilite|glauberite|perlite|vermiculite|sillimanite|kyanite|andalusite|nepheline|soda|trona|arsenic|iodine|bromine|sodium/, 'industrialOther'],
];
function groupsOf(...strs) {
  const out = [];
  for (const s0 of strs) {
    if (!s0) continue;
    for (const part of String(s0).toLowerCase().split(/[,;|/]| and |-/)) {
      const s = part.trim(); if (!s) continue;
      for (const [re, g] of RULES) if (re.test(s)) { if (!out.includes(g)) out.push(g); break; }
    }
  }
  return out;
}
// 中文名称关键词（OSM / Wikidata 中文名）
const ZH_RULES = [
  [/煤|油田|气田|采油|石油|天然气/, 'energy'], [/稀土/, 'rareEarth'], [/锂/, 'lithium'], [/铀/, 'uranium'], [/钨/, 'tungsten'], [/钼/, 'molybdenum'],
  [/锑/, 'antimony'], [/汞|水银|朱砂|辰砂/, 'mercury'], [/锡/, 'tin'], [/铝/, 'aluminium'], [/锰/, 'manganese'], [/铬/, 'chromium'], [/钒/, 'vanadium'],
  [/钛/, 'titanium'], [/镍|钴/, 'nickelCobalt'], [/铂|钯/, 'pgm'], [/铜/, 'copper'], [/铅|锌/, 'leadZinc'], [/金矿|黄金|金厂|金山矿/, 'gold'], [/银矿/, 'silver'],
  [/铋|镓|锗|铟|铌|钽|铍|锆|锶|铷|铯/, 'rareMetals'], [/铁矿|铁选|铁山|钢铁/, 'iron'], [/钾/, 'potash'], [/磷/, 'phosphate'], [/盐/, 'salt'], [/硼/, 'boron'],
  [/萤石|氟/, 'fluorite'], [/石墨/, 'graphite'], [/菱镁|镁/, 'magnesite'], [/重晶石/, 'barite'], [/高岭|瓷土|黏土|粘土|膨润土/, 'clay'], [/石膏/, 'gypsum'],
  [/滑石/, 'talc'], [/石棉/, 'asbestos'], [/硫/, 'sulfur'], [/硅|石英/, 'silica'], [/玉石|玉矿|玉料|采玉|和田玉|岫玉|独山玉|翡翠|宝石|水晶|玛瑙|绿松石/, 'gem'], [/大理石|汉白玉/, 'marble'],
  [/石灰|石料|采石|砂石|石场|石厂|花岗|石矿|碎石|沙场|砂场|采砂|白云岩|水泥/, 'stone'],
];
// 地名里的矿种字（无锡、锡林郭勒、铜川、铜仁、盐城、玉溪……）先去掉，避免误判
const ZH_PLACE_NOISE = /无锡|锡林郭勒|锡林浩特|锡山区|锡盟|铜川|铜仁|铜梁|铜鼓|铜山区|盐城|盐源|盐边|盐亭|盐津|盐山|玉溪|玉林|玉门|玉树|玉环|玉田|玉山|玉屏|玉龙(?!铜)|金华|金昌|金州|金堂|金寨|金湖|金沙|金乡|金平|金秀|金门|金川县|银川|白银市|铁岭|铁力|铁门关|铝城/g;
function groupsZh(s) {
  const out = [];
  if (!s) return out;
  const t = String(s).replace(ZH_PLACE_NOISE, '');
  for (const [re, g] of ZH_RULES) if (re.test(t) && !out.includes(g)) out.push(g);
  return out;
}
// 名称本身含有误导性矿种字的著名矿山：按名称直接给定矿种（覆盖关键词与 Wikidata P1056）
const NAME_FIX = [
  [/^(锡矿山|xikuangshan)/i, ['antimony']],
  [/^(锡铁山|xitieshan)/i, ['leadZinc']],
  [/^(金川(镍|铜镍)?矿|jinchuan (mine|nickel))/i, ['nickelCobalt', 'copper']],
  [/^(玉龙铜矿|yulong (copper )?(mine|deposit))/i, ['copper', 'molybdenum']],
  [/^(金堆城|jinduicheng)/i, ['molybdenum']],
  [/^(白云鄂博|bayan ?obo)/i, ['rareEarth', 'iron']],
];
const nameFix = (...names) => { for (const n of names) { if (!n) continue; for (const [re, gs] of NAME_FIX) if (re.test(String(n).trim())) return [...gs]; } return null; };
const OSM_RES = { iron_ore: 'iron', iron: 'iron', copper: 'copper', gold: 'gold', silver: 'silver', lead: 'leadZinc', zinc: 'leadZinc', tin: 'tin', bauxite: 'aluminium', aluminium: 'aluminium', manganese: 'manganese', molybdenum: 'molybdenum', molybdenite: 'molybdenum', tungsten: 'tungsten', lithium: 'lithium', 'rare earth': 'rareEarth', rare_earth: 'rareEarth', 'bastnäsite': 'rareEarth', monazite: 'rareEarth', niobium: 'rareMetals', nickel: 'nickelCobalt', asbestos: 'asbestos', salt: 'salt', potash: 'potash', phosphate: 'phosphate', magnesium: 'magnesite', magnesite: 'magnesite', graphite: 'graphite', fluorite: 'fluorite', gypsum: 'gypsum', clay: 'clay', kaolin: 'clay', marble: 'marble', granite: 'stone', limestone: 'stone', stone: 'stone', aggregate: 'stone', sand: 'stone', gravel: 'stone', dimension_stone: 'stone', concrete: 'stone', cement: 'stone', chalk: 'stone', dolomite: 'stone', coal: 'energy', oil: 'energy', gas: 'energy', uranium: 'uranium', antimony: 'antimony', mercury: 'mercury', titanium: 'titanium', vanadium: 'vanadium', chromium: 'chromium', jade: 'gem', gemstone: 'gem', silica: 'silica', quartz: 'silica', sulfur: 'sulfur', pyrite: 'sulfur', barite: 'barite', talc: 'talc', boron: 'boron' };
function groupsOsm(res) {
  const out = [];
  if (!res) return out;
  for (const r of String(res).toLowerCase().split(/[;,]/)) { const g = OSM_RES[r.trim()]; if (g && !out.includes(g)) out.push(g); }
  return out;
}

// ---------------------------------------------------------------- 县界（点 → 县）
// 只读 raw/boundaries（地基阶段已下载的 DataV 边界），与 01-grid.mjs 相同的层级逻辑
function loadUnits() {
  const B = path.join(ROOT, 'raw/boundaries');
  const read = (n) => { const f = path.join(B, n); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
  const country = read('100000_full.json');
  const units = [];
  const push = (adcode, geom) => {
    if (!geom) return;
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    let bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of polys) for (const [x, y] of p[0]) { if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x > bb[2]) bb[2] = x; if (y > bb[3]) bb[3] = y; }
    units.push({ adcode: String(adcode), polys, bb });
  };
  for (const P of country.features) {
    const pp = P.properties;
    if (pp.level !== 'province') continue;
    const pj = read(`${pp.adcode}_full.json`);
    if (!pj) { push(pp.adcode, P.geometry); continue; }
    const isMuni = pj.features.every((f) => f.properties.level === 'district');
    for (const C of pj.features) {
      const cp = C.properties;
      const cj = cp.childrenNum ? read(`${cp.adcode}_full.json`) : null;
      if (!isMuni && cj) for (const D of cj.features) push(D.properties.adcode, D.geometry);
      else push(cp.adcode, C.geometry);
    }
  }
  return units;
}
function ringHas(r, x, y) {
  let ins = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function makeLocator() {
  const units = loadUnits();
  return (lon, lat) => {
    for (const u of units) {
      if (lon < u.bb[0] || lon > u.bb[2] || lat < u.bb[1] || lat > u.bb[3]) continue;
      for (const p of u.polys) {
        if (!ringHas(p[0], lon, lat)) continue;
        let hole = false;
        for (let k = 1; k < p.length; k++) if (ringHas(p[k], lon, lat)) { hole = true; break; }
        if (!hole) return u.adcode;
      }
    }
    return null;
  };
}

// ---------------------------------------------------------------- 读取各来源
const records = []; // {src, name, nameZh, lon, lat, groups, commodity, kind, producer, major, sizeNote, props}
const failed = [];
const srcCount = {};
function add(r) {
  if (!Number.isFinite(r.lon) || !Number.isFinite(r.lat)) return;
  if (r.lon < 72 || r.lon > 136 || r.lat < 17 || r.lat > 54.5) return;
  r.groups = r.groups.filter((g) => g !== 'energy' && g !== 'steelPlant' ? true : r.kind === 'plant' && g === 'steelPlant');
  if (!r.groups.length) return;
  records.push(r);
  srcCount[r.src] = (srcCount[r.src] || 0) + 1;
}

async function main() {
  // 1. USGS OFR 2026-1018 表 5：主要矿山与加工厂（2026）
  const f2026 = await ensure('ofr20261018_full.html', 'https://pubs.usgs.gov/publication/ofr20261018/full');
  {
    const $ = cheerio.load(fs.readFileSync(f2026, 'utf8'));
    const t = $('table').filter((i, el) => /Major mines and mineral processing plants/.test($(el).find('caption').text())).first();
    let section = '';
    t.find('tbody tr').each((i, tr) => {
      const tds = $(tr).find('td');
      if (tds.length < 7) { const s = $(tr).text().trim(); if (s) section = s; return; }
      const cell = (k) => { const c = $(tds[k]).clone(); const sup = c.find('sup').text().trim(); c.find('sup').remove(); return { v: c.text().trim().replace(/\s+/g, ' '), sup }; };
      const prod = cell(0).v, company = cell(1).v, fac = cell(2), prov = cell(3).v, cap = cell(4), lat = num(cell(5).v), lon = num(cell(6).v);
      const isMine = /mine/i.test(fac.v) || /^Mine|Bauxite|Phosphate rock|Fluorspar|Graphite|Talc|Iron ore, mine/i.test(prod);
      const capVal = num(cap.v);
      const unit = cap.sup.split(',').includes('6') ? 't/yr' : 'kt/yr';
      add({ src: 'usgs2026', name: fac.v, lon, lat, groups: groupsOf(section, prod), commodity: `${section}: ${prod}`, kind: isMine ? 'mine' : 'plant', producer: true, major: true,
        claimProv: prov, props: { company, province: prov, capacity: capVal, capacityUnit: capVal == null ? null : unit, capacityNote: 'USGS OFR 2026-1018 表5 年产能（估算）' } });
    });
  }
  // 2. USGS OFR 2010-1254 Mineral Facilities of Asia and the Pacific（2007）
  const fAsia = await ensure('USGS_ofr2010_1254_table.xlsx', 'https://pubs.usgs.gov/of/2010/1254/USGS_ofr2010_1254_table.xlsx');
  {
    const wb = XLSX.readFile(fAsia);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    const dms = (s) => { const m = String(s || '').match(/(\d+)°\s*(\d+)'\s*([NSEW])/); if (!m) return null; const v = +m[1] + +m[2] / 60; return /[SW]/.test(m[3]) ? -v : v; };
    for (const r of rows) {
      if (r[2] !== 'China' || !['Mine', 'Plant'].includes(r[6])) continue;
      const lat = dms(r[7]) ?? num(r[9]), lon = dms(r[8]) ?? num(r[10]);
      add({ src: 'usgsAsia2007', name: r[5], lon, lat, groups: groupsOf(r[3]), commodity: r[3], kind: r[6] === 'Mine' ? 'mine' : 'plant', producer: /active/i.test(r[16] || ''), major: r[6] === 'Mine',
        claimProv: String(r[4] || '').split(',').pop().trim(), props: { location: r[4], company: r[13], status: r[16], capacity: num(r[17]), capacityUnit: r[18], year: 2007 } });
    }
  }
  // 3. USGS OFR 2005-1294 Major mineral deposits of the world
  const dMaj = await ensureZip('ofr20051294-csv.zip', 'https://mrdata.usgs.gov/major-deposits/ofr20051294-csv.zip', 'major');
  for (const r of readCsv(path.join(dMaj, 'ofr20051294/deposit.csv'))) {
    if (r.country !== 'China') continue;
    add({ src: 'usgsMajor2005', name: r.dep_name, lon: num(r.longitude), lat: num(r.latitude), groups: groupsOf(r.commodity), commodity: r.commodity, kind: 'deposit', producer: false, major: true,
      props: { depType: r.dep_type, model: r.model_name || null, url: `https://mrdata.usgs.gov/major-deposits/show-ofr20051294.php?gid=${r.gid}` } });
  }
  // 4. USGS 全球矿床类型数据库（斑岩铜、沉积铅锌、沉积铜、VMS、碳酸岩、稀土、钾盐、磷矿）
  const typed = [
    ['porcu', 'porcu/main.csv', 'Porphyry Cu', (r) => `copper${num(r.mogrd) ? ',molybdenum' : ''}${num(r.augrd) ? ',gold' : ''}`],
    ['sedznpb', 'sedznpb/main.csv', 'Sediment-hosted Zn-Pb', () => 'zinc,lead'],
    ['sedcu', 'sedcu/main.csv', 'Sediment-hosted Cu', () => 'copper'],
    ['vms', 'vms/main.csv', 'Volcanogenic massive sulfide', () => 'copper,zinc,lead'],
    ['carbonatite', 'carbonatite/main.csv', 'Carbonatite', () => 'rare earth,niobium'],
    ['ree', 'ree/main.csv', 'REE deposit', () => 'rare earth'],
  ];
  for (const [id, file, label, com] of typed) {
    const d = await ensureZip(`${id}-csv.zip`, `https://mrdata.usgs.gov/${id}/${id}-csv.zip`, id);
    for (const r of readCsv(path.join(d, file), 'latin1')) {
      if (!/china/i.test(r.country || '') && r.cntrycd !== 'CINA') continue;
      const ore = num(r.oreton); // Mt
      const status = r.status || '';
      add({ src: 'usgs_' + id, claimProv: r.stprov, name: r.depname, lon: num(r.longitude), lat: num(r.latitude), groups: groupsOf(com(r)), commodity: label, kind: 'deposit',
        producer: /producer|active/i.test(status), major: (ore != null && ore >= 50) || /current producer|active ree producer/i.test(status),
        props: { oreMt: ore, cuPct: num(r.cugrd) || null, znPct: num(r.zngrd) || null, pbPct: num(r.pbgrd) || null, status: status || null, url: `https://mrdata.usgs.gov/${id}/show-${id}.php?rec_id=${r.rec_id}` } });
    }
  }
  {
    const d = await ensureZip('potash-csv.zip', 'https://mrdata.usgs.gov/potash/potash-csv.zip', 'potash');
    for (const r of readCsv(path.join(d, 'potash/deposit.csv'), 'latin1')) {
      if (r.country !== 'China') continue;
      add({ src: 'usgs_potash', name: r.site_name, lon: num(r.longitude), lat: num(r.latitude), groups: groupsOf('potash', r.commods.includes('LI') ? 'lithium' : '', r.commods.includes(' B ') ? 'boron' : '', /halite|NACL| NA /i.test(r.commods) ? 'salt' : ''),
        commodity: 'Potash ' + r.commods, kind: r.type_rec === 'mine' ? 'mine' : 'deposit', producer: /active/i.test(r.p_status), major: /active/i.test(r.p_status),
        props: { depType: r.dep_type, basin: r.basin, status: r.p_status || null, url: `https://mrdata.usgs.gov/potash/show-potash.php?gid=${r.gid}` } });
    }
    const dp = await ensureZip('phosphate-csv.zip', 'https://mrdata.usgs.gov/phosphate/phosphate-csv.zip', 'phosphate');
    for (const r of readCsv(path.join(dp, 'phosphate/main.csv'), 'latin1')) {
      if (r.country !== 'China') continue;
      add({ src: 'usgs_phosphate', name: r.site_name || r.location, lon: num(r.longitude), lat: num(r.latitude), groups: groupsOf('phosphate', r.commodity), commodity: 'Phosphate', kind: 'deposit',
        producer: /active|producer|^yes/i.test(r.prod || ''), major: false, props: { resources: r.resources || null, prod: r.prod || null, url: `https://mrdata.usgs.gov/phosphate/show-phosphate.php?rec_no=${r.rec_no}` } });
    }
  }
  // 5. USGS MRDS
  const dMrds = await ensureZip('mrds-csv.zip', 'https://mrdata.usgs.gov/mrds/mrds-csv.zip', 'mrds');
  {
    const rows = Papa.parse(fs.readFileSync(path.join(dMrds, 'mrds.csv'), 'utf8'), { header: true, skipEmptyLines: true }).data;
    for (const r of rows) {
      if (!['China', 'Taiwan', 'Hong Kong'].includes(r.country)) continue;
      const com = [r.commod1, r.commod2, r.commod3].filter(Boolean).join(', ');
      const ps = r.prod_size;
      add({ src: 'mrds', name: r.site_name, lon: num(r.longitude), lat: num(r.latitude), groups: groupsOf(r.commod1, r.commod2, r.commod3), commodity: com,
        kind: r.dev_stat === 'Plant' ? 'plant' : 'deposit', producer: /producer/i.test(r.dev_stat), major: ps === 'L', medium: ps === 'M',
        claimProv: r.state, props: { devStat: r.dev_stat || null, prodSize: { S: '小', M: '中', L: '大', N: '无产量', Y: '有产量', U: '未知' }[ps] || null, depType: r.dep_type || null, url: r.url } });
    }
  }
  // 6. Wikidata：中国境内矿山（mine 及其子类）
  const wd = await sparql('wikidata_mines_zh.json', `SELECT ?item ?zh ?en ?coord (GROUP_CONCAT(DISTINCT ?prodL;separator="|") AS ?prods) (SAMPLE(?zhw) AS ?zhwiki) (SAMPLE(?enw) AS ?enwiki) WHERE {
    ?item wdt:P31/wdt:P279* wd:Q820477; wdt:P17 wd:Q148; wdt:P625 ?coord.
    OPTIONAL{?item wdt:P1056 ?prod. ?prod rdfs:label ?prodL FILTER(lang(?prodL)="en")}
    OPTIONAL{?item rdfs:label ?zh FILTER(lang(?zh) IN ("zh","zh-hans","zh-cn"))}
    OPTIONAL{?item rdfs:label ?en FILTER(lang(?en)="en")}
    OPTIONAL{?zhw schema:about ?item; schema:isPartOf <https://zh.wikipedia.org/>}
    OPTIONAL{?enw schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>}
  } GROUP BY ?item ?zh ?en ?coord`);
  {
    const seen = new Set();
    for (const b of wd.results.bindings) {
      const q = b.item.value.split('/').pop();
      if (seen.has(q)) continue; seen.add(q);
      const m = b.coord.value.match(/Point\(([-\d.]+) ([-\d.]+)\)/); if (!m) continue;
      const zh = b.zh?.value, en = b.en?.value;
      let gs = nameFix(zh, en) || groupsOf(b.prods?.value);
      if (!gs.length) gs = groupsZh(zh);
      if (!gs.length && en) gs = groupsOf(en.replace(/\bmine\b|\bquarry\b|\bdeposit\b/gi, ''));
      if (!gs.length) gs = ['unknownMine'];
      if (process.env.DBG) console.log('WD', gs.join('+'), en, zh);
      add({ src: 'wikidata', name: en || zh || q, nameZh: zh, lon: +m[1], lat: +m[2], groups: gs, commodity: b.prods?.value || '', kind: 'mine', producer: false, major: false,
        props: { wikidata: q, wiki: b.zhwiki?.value || b.enwiki?.value || null } });
    }
  }
  // 7. OSM：采石场/矿井/平硐/矿区（Overpass）
  const qMine = (iso) => `[out:json][timeout:300];area["ISO3166-1"="${iso}"][admin_level=2]->.a;(nwr["landuse"="quarry"](area.a);nwr["man_made"="mineshaft"](area.a);nwr["man_made"="adit"](area.a);nwr["resource"](area.a);nwr["industrial"="mine"](area.a);nwr["landuse"="industrial"]["industrial"~"mine|mining"](area.a););out center tags;`;
  const qSalt = (iso) => `[out:json][timeout:300];area["ISO3166-1"="${iso}"][admin_level=2]->.a;(nwr["landuse"="salt_pond"](area.a);nwr["industrial"="salt"](area.a););out center tags;`;
  const osm = await overpass('osm_mining.json', qMine('CN'));
  // 台湾在 OSM 里是单独的 ISO3166-1=TW 区域，CN 查询不含台湾，另查一次
  let twOsm = true;
  for (const [file, q, tgt] of [['osm_mining_tw.json', qMine('TW'), osm]]) {
    try { tgt.elements.push(...(await overpass(file, q)).elements); } catch (e) { twOsm = false; failed.push('Overpass 台湾 ' + file + ': ' + e.message); }
  }
  const osmQuarry = []; // 未命名且无矿种的采石场，只计数
  for (const e of osm.elements) {
    const t = e.tags || {};
    if (['goods_conveyor', 'tailings_pond', 'works'].includes(t.man_made) || t.landuse === 'industrial' && !t.industrial) continue;
    const lon = e.lon ?? e.center?.lon, lat = e.lat ?? e.center?.lat;
    if (lon == null) continue;
    const nm = t['name:zh'] || t.name || '';
    let gs = nameFix(nm, t['name:en']) || groupsOsm(t.resource);
    if (!gs.length) gs = groupsZh(nm);
    if (!gs.length && t['name:en']) gs = groupsOf(t['name:en']);
    if (gs.includes('energy')) continue;
    if (!gs.length || (gs.length === 1 && gs[0] === 'stone')) {
      if (t.landuse === 'quarry' || gs[0] === 'stone') { osmQuarry.push({ lon, lat, name: nm || null, id: `${e.type}/${e.id}`, resource: t.resource || null }); continue; }
      if (!nm) { osmQuarry.push({ lon, lat, name: null, id: `${e.type}/${e.id}`, mineshaft: true }); continue; }
      gs = ['unknownMine'];
    }
    add({ src: 'osm', name: nm || t.resource, lon, lat, groups: gs, commodity: t.resource || '', kind: t.landuse === 'quarry' ? 'quarry' : 'mine', producer: false, major: false, props: { osm: `${e.type}/${e.id}` } });
  }
  // 盐田 / 盐场
  const osmSalt = await overpass('osm_salt.json', qSalt('CN'));
  try { osmSalt.elements.push(...(await overpass('osm_salt_tw.json', qSalt('TW'))).elements); } catch (e) { twOsm = false; failed.push('Overpass 台湾 osm_salt_tw.json: ' + e.message); }
  const saltPonds = [];
  for (const e of osmSalt.elements) {
    const lon = e.lon ?? e.center?.lon, lat = e.lat ?? e.center?.lat;
    if (lon == null) continue;
    saltPonds.push({ lon, lat, name: e.tags?.name || null, id: `${e.type}/${e.id}` });
  }
  // 8. 名玉/印石/名砚石产地（人工名单；逐条用中文维基百科条目核对产地关键词）
  const STONES = [
    ['和田玉', '和田县', 653221, /和田/], ['独山玉', '卧龙区(南阳独山)', 411303, /南阳|独山/],
    ['寿山石', '晋安区(福州寿山乡)', 350111, /寿山/], ['青田石', '青田县', 331121, /青田/],
    ['昌化鸡血石', '临安区(昌化)', 330112, /昌化|临安/], ['巴林石', '巴林右旗', 150423, /巴林右旗|巴林/], ['端砚', '端州区(肇庆)', 441202, /肇庆|端州|端溪/],
    ['歙砚', '歙县', 341021, /歙县/], ['洮砚', '卓尼县', 623022, /卓尼|洮/], ['黄龙玉', '龙陵县', 530523, /龙陵/],
  ];
  const counties0 = loadCounties();
  const stoneOk = [];
  for (const [nm, place, ad, re] of STONES) {
    const neg = path.join(RAW, `zhwiki/${nm}.404`);
    if (fs.existsSync(neg)) { failed.push('zh.wikipedia 无此条目 ' + nm); continue; }
    const f = await ensure(`zhwiki/${nm}.json`, `https://zh.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(nm)}`).catch((e) => { if (/HTTP 404/.test(e.message)) fs.writeFileSync(neg, ''); return null; });
    if (!f) { failed.push('zh.wikipedia summary ' + nm); continue; }
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const u = counties0.byAdcode[ad];
    if (!u || !re.test(j.extract || '')) { failed.push(`名石核对未通过: ${nm}（维基摘要未见产地关键词或县码不存在）`); continue; }
    stoneOk.push(nm);
    add({ src: 'curatedStone', name: nm, nameZh: nm, lon: u.lon, lat: u.lat, groups: ['gem'], commodity: nm, kind: 'deposit', producer: true, major: false,
      props: { origin: place, precision: '县级中心点', wiki: j.content_urls?.desktop?.page || `https://zh.wikipedia.org/wiki/${encodeURIComponent(nm)}` } });
  }

  // ---------------------------------------------------------------- 定位到 hex / 县
  const grid = loadGrid();
  const N = grid.hexes.length;
  const counties = counties0;
  const locate = makeLocator();
  let dropped = 0;
  // 质检：来源自带的省名与坐标落点所在省不一致的记录剔除（坐标错误，如 2007 亚太设施表把南京的锗厂放在上海）
  const PROV_EN = { anhui: 34, beijing: 11, chongqing: 50, fujian: 35, gansu: 62, guangdong: 44, guangxi: 45, guizhou: 52, hainan: 46, hebei: 13, heilongjiang: 23, henan: 41, hubei: 42, hunan: 43, 'inner mongolia': 15, 'nei mongol': 15, jiangsu: 32, jiangxi: 36, jilin: 22, liaoning: 21, ningxia: 64, qinghai: 63, shaanxi: 61, shandong: 37, shanghai: 31, shanxi: 14, sichuan: 51, tianjin: 12, tibet: 54, xizang: 54, xinjiang: 65, sinkiang: 65, yunnan: 53, zhejiang: 33, 'hong kong': 81, taiwan: 71 };
  const provOfClaim = (c) => { if (!c) return null; const l = String(c).toLowerCase().replace(/[*[(].*$/, '').trim(); if (PROV_EN[l]) return PROV_EN[l]; const hits = Object.keys(PROV_EN).filter((k) => l.includes(k)); return hits.length === 1 ? PROV_EN[hits[0]] : null; };
  const provMismatch = [];
  const provHexes = {};
  for (const h of grid.hexes) if (h.land > 0 && h.prov) (provHexes[String(h.prov).slice(0, 2)] ||= []).push(h);
  const distToProv = (lon, lat, p) => { let best = Infinity; for (const h of provHexes[String(p)] || []) { const dy = (lat - h.lat) * 111.2, dx = (lon - h.lon) * 111.2 * Math.cos(lat * Math.PI / 180); const d = Math.hypot(dx, dy) - 14.4; if (d < best) best = d; } return Math.max(0, best); };
  for (const r of records) {
    r.county = locate(r.lon, r.lat);
    const cp = provOfClaim(r.claimProv);
    const lp = r.county ? +String(r.county).slice(0, 2) : null;
    const HIST = { 44: [46], 51: [50] }; // 旧行政区划：广东含海南(1988前)、四川含重庆(1997前)
    if (r.county && cp && lp !== cp && !(HIST[cp] || []).includes(lp) && distToProv(r.lon, r.lat, cp) > (r.src === 'usgsAsia2007' ? 10 : 40)) {
      // 落点离来源所称省份超过 40 km：坐标或省名必有一错，无法判断哪个错 → 保留为点(locConflict)，但不计入格子/县统计与资源
      r.locConflict = true; provMismatch.push(`${r.src}: ${r.name} (${r.claimProv}) @ ${r.lon.toFixed(2)},${r.lat.toFixed(2)} → ${r.county}`);
    }
    r.hex = hexOfLonLat(r.lon, r.lat);
    if (!r.county) { r.drop = true; dropped++; }
    else if (r.hex < 0) {
      // 网格外（三沙等）：保留县归属，不入 hex
    }
  }
  const inChina = records.filter((r) => !r.drop);
  console.log('records', records.length, 'outside China polygons dropped', dropped, 'province mismatch flagged', provMismatch.length);

  // ---------------------------------------------------------------- 去重合并
  const PRIORITY = ['usgs2026', 'usgsAsia2007', 'usgs_porcu', 'usgs_sedznpb', 'usgs_sedcu', 'usgs_vms', 'usgs_carbonatite', 'usgs_ree', 'usgs_potash', 'usgs_phosphate', 'usgsMajor2005', 'mrds', 'curatedStone', 'wikidata', 'osm'];
  inChina.sort((a, b) => PRIORITY.indexOf(a.src) - PRIORITY.indexOf(b.src));
  const dist = (a, b) => { const dy = (a.lat - b.lat) * 111.2, dx = (a.lon - b.lon) * 111.2 * Math.cos(a.lat * Math.PI / 180); return Math.hypot(dx, dy); };
  const sites = [];
  const cellIdx = new Map();
  const ck = (lon, lat) => `${Math.floor(lon / 0.1)},${Math.floor(lat / 0.1)}`;
  // 名称归一：去掉矿种词/设施词/括号，保留矿床本名（Bayan Obo / Banyan Obo Mine / Bayan Obo (Baotou) → bayanobo）
  const NAME_STOP = /\b(mine|mines|deposits?|ore|ores|plant|smelter|refinery|operations?|district|field|prospect|occurrence|at|in|of|the|iron|copper|gold|silver|lead|zinc|tin|tungsten|antimony|mercury|molybdenum|nickel|phosphate|manganese|bauxite|aluminum|aluminium|rare|earth|ree|pb|zn|cu|au|ag|ti|magnetite|porphyry|polymetallic|open|pit|underground|gold-copper|copper-gold)\b/g;
  const NAME_ALIAS = { banyanobo: 'bayanobo', baiyunebo: 'bayanobo', doubaoshan: 'duobaoshan' };
  const normName = (n) => {
    if (!n) return null;
    let s = String(n).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\(.*?\)|（.*?）/g, ' ').replace(/[/_-]/g, ' ').replace(NAME_STOP, ' ').replace(/[^a-z]/g, '');
    s = NAME_ALIAS[s] || s;
    return s.length >= 5 ? s : null;
  };
  const namesOf = (x) => [x.name, x.nameZh, ...(x.alt || [])].map(normName).filter(Boolean);
  const nameIdx = new Map(); // normName → [site]
  const indexNames = (s, r) => { for (const k of namesOf(r)) { if (!nameIdx.has(k)) nameIdx.set(k, []); const a = nameIdx.get(k); if (!a.includes(s)) a.push(s); } };
  const share = (s, r) => s.groups.some((g) => r.groups.includes(g)) || r.groups.includes('unknownMine') || s.groups.includes('unknownMine');
  const nameConflict = [];
  const mergeLog = { radius: 0, sameName: 0, sameNameSameSpot: 0, majorNear: 0 };
  for (const r of inChina) {
    const isPlant = r.kind === 'plant';
    const R = isPlant ? 2 : 4; // km
    let hit = null;
    const cx = Math.floor(r.lon / 0.1), cy = Math.floor(r.lat / 0.1);
    outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const s of cellIdx.get(`${cx + dx},${cy + dy}`) || []) {
        if ((s.kind === 'plant') !== isPlant || s.nameConflict) continue;
        if (share(s, r) && dist(s, r) <= R) { hit = s; mergeLog.radius++; break outer; }
      }
    }
    // 跨来源同名：同一矿床在不同来源里坐标常差 5–150 km（0.5° 精度、城市中心点、录入错误）。
    // 同名 + 同类(矿/厂) + 共享矿种 + 150 km 内 → 合并，保留优先级更高来源的坐标；
    // 同名同点(<1 km，如 2007 表同一城市中心点的“Mine at Baotou”石棉与铁)→ 不论矿种合并；
    // 同名、共享矿种、但距离 >150 km 且对方是大型矿，而本记录也是大型或坐标只到 0.5° → 低优先级记录标 locConflict（如 OFR2005 放在河北丰宁的“Bayan Obo”）。
    if (!hit) {
      let far = null;
      for (const k of namesOf(r)) for (const s of nameIdx.get(k) || []) {
        if (hit) break;
        if ((s.kind === 'plant') !== isPlant) continue;
        const d = dist(s, r);
        if (d < 1) { hit = s; mergeLog.sameNameSameSpot++; }
        else if (share(s, r) && d <= 150) { hit = s; mergeLog.sameName++; }
        else if (share(s, r) && s.major && !s.locConflict) far = [s, d];
      }
      const coarse = (v) => Math.abs(v * 2 - Math.round(v * 2)) < 0.02; // 坐标只到 0.5°
      if (!hit && far && !r.locConflict && (r.major || (coarse(r.lon) && coarse(r.lat)))) {
        r.locConflict = true; r.nameConflict = true;
        nameConflict.push(`${r.src}: ${r.name} @ ${r.lon.toFixed(2)},${r.lat.toFixed(2)} 与 ${far[0].src[0]} 同名大型矿 @ ${far[0].lon.toFixed(2)},${far[0].lat.toFixed(2)} 相距 ${far[1].toFixed(0)} km`);
      }
    }
    // 大型记录（非 2026 表）在 12 km 内遇到已有的同矿种大型矿 → 视为同一矿床
    if (!hit && r.major && r.src !== 'usgs2026' && !isPlant) {
      let best = null, bd = 12;
      for (const s of sites) { if (!s.major || s.kind === 'plant' || !share(s, r)) continue; const d = dist(s, r); if (d <= bd) { bd = d; best = s; } }
      if (best) { hit = best; mergeLog.majorNear++; }
    }
    if (hit) {
      indexNames(hit, r);
      for (const g of r.groups) if (g !== 'unknownMine' && !hit.groups.includes(g)) hit.groups.push(g);
      if (hit.groups.length > 1) hit.groups = hit.groups.filter((g) => g !== 'unknownMine');
      if (!hit.src.includes(r.src)) hit.src.push(r.src);
      if (!r.locConflict) hit.locConflict = false;
      hit.producer ||= r.producer; hit.major ||= r.major; hit.medium ||= r.medium;
      if (!hit.nameZh && r.nameZh) hit.nameZh = r.nameZh;
      hit.alt.push(r.name);
      for (const [k, v] of Object.entries(r.props || {})) if (v != null && hit.props[k] == null) hit.props[k] = v;
      hit.n++;
      continue;
    }
    const s = { ...r, src: [r.src], groups: [...r.groups], alt: [], props: { ...(r.props || {}) }, n: 1 };
    sites.push(s);
    if (!s.locConflict) indexNames(s, r);
    const key = ck(r.lon, r.lat);
    if (!cellIdx.has(key)) cellIdx.set(key, []);
    cellIdx.get(key).push(s);
  }
  // 未知矿种的 OSM/Wikidata 矿山：保留为点，但不计入矿种
  for (const s of sites) {
    s.score = Math.min(5, 1 + (s.producer ? 1 : 0) + (s.major ? 3 : 0) + (s.medium ? 1 : 0));
    s.tier = s.major ? 'major' : s.producer ? 'producer' : 'occurrence';
  }
  const deposits = sites.filter((s) => s.kind !== 'plant' && !s.locConflict);
  const plants = sites.filter((s) => s.kind === 'plant' && !s.locConflict);
  console.log('mergeLog', mergeLog, 'nameConflict', nameConflict);
  console.log('sites', sites.length, 'deposits', deposits.length, 'plants', plants.length, 'osm quarries (unnamed)', osmQuarry.length, 'salt ponds', saltPonds.length);

  // ---------------------------------------------------------------- hex 聚合
  const isLand = grid.hexes.map((h) => h.land > 0);
  const mk = () => new Float64Array(N);
  const catCount = Object.fromEntries(Object.keys(CATS).map((c) => [c, mk()]));
  const sitesTot = mk(), scoreTot = mk(), majorTot = mk(), plantsTot = mk(), quarries = mk(), saltworks = mk();
  const groupScore = Array.from({ length: N }, () => null); // hex → {group: score}
  const addGS = (h, g, v) => { if (!groupScore[h]) groupScore[h] = {}; groupScore[h][g] = (groupScore[h][g] || 0) + v; };
  for (const s of deposits) {
    if (s.hex < 0) continue;
    sitesTot[s.hex]++; scoreTot[s.hex] += s.score; if (s.major) majorTot[s.hex]++;
    const cats = new Set();
    s.groups.forEach((g, k) => { if (!GROUPS[g]) return; cats.add(GROUPS[g][1]); addGS(s.hex, g, s.score * (k === 0 ? 1 : 0.6)); });
    for (const c of cats) catCount[c][s.hex]++;
  }
  for (const s of plants) if (s.hex >= 0) plantsTot[s.hex]++;
  for (const q of osmQuarry) { const h = hexOfLonLat(q.lon, q.lat); if (h >= 0) { quarries[h]++; } }
  for (const q of osmQuarry) { const h = hexOfLonLat(q.lon, q.lat); if (h >= 0 && !q.mineshaft) catCount.stone[h]++; }
  for (const p of saltPonds) { const h = hexOfLonLat(p.lon, p.lat); if (h >= 0) saltworks[h]++; }
  for (let h = 0; h < N; h++) {
    if (quarries[h]) addGS(h, 'stone', Math.min(3, quarries[h] / 3));
    if (saltworks[h]) addGS(h, 'salt', Math.min(3, saltworks[h] * 0.5));
  }
  // 《文明》资源
  const civHex = new Array(N).fill(null);
  const civCount = {};
  for (let h = 0; h < N; h++) {
    const gsx = groupScore[h]; if (!gsx) continue;
    const byCiv = {};
    for (const [g, v] of Object.entries(gsx)) { const c = GROUP2CIV[g]; if (!c) continue; byCiv[c] = (byCiv[c] || 0) + v * CIV_W[CIV[c][1]]; }
    let best = null, bv = 0;
    for (const [c, v] of Object.entries(byCiv)) {
      if (c === 'stone' && (v < 1 || Object.keys(byCiv).length > 1)) continue; // 至少 3 处采石场，且格内没有其他矿种
      if (v > bv) { bv = v; best = c; }
    }
    if (best) { civHex[h] = best; civCount[best] = (civCount[best] || 0) + 1; }
  }

  // ---------------------------------------------------------------- 省级：储量（2016）+ 原盐产量（2023）
  const nbsRes = readCsv(path.join(RAW, 'nbs/nbs2017_reserves_by_province_2016.csv'));
  const nbsSalt = readCsv(path.join(RAW, 'nbs/nbs2024_salt_by_province_2023.csv'));
  const provByName = {};
  for (const u of Object.values(counties.byAdcode)) provByName[u.provName] = String(u.prov);
  const provAd = (nm) => { const k = Object.keys(provByName).find((p) => p.startsWith(nm)); return k ? provByName[k] : null; };
  const RES_COLS = [
    ['ironOre', '铁矿基础储量(矿石)', '亿吨', 'iron'], ['manganeseOre', '锰矿基础储量(矿石)', '万吨', 'manganese'], ['chromiumOre', '铬矿基础储量(矿石)', '万吨', 'chromium'],
    ['vanadium', '钒矿基础储量', '万吨', 'vanadium'], ['titaniumIlmenite', '原生钛铁矿基础储量', '万吨', 'titanium'], ['copperMetal', '铜矿基础储量(铜)', '万吨', 'copper'],
    ['leadMetal', '铅矿基础储量(铅)', '万吨', 'leadZinc'], ['zincMetal', '锌矿基础储量(锌)', '万吨', 'leadZinc'], ['bauxiteOre', '铝土矿基础储量(矿石)', '万吨', 'aluminium'],
    ['magnesiteOre', '菱镁矿基础储量(矿石)', '万吨', 'magnesite'], ['pyriteOre', '硫铁矿基础储量(矿石)', '万吨', 'sulfur'], ['phosphateOre', '磷矿基础储量(矿石)', '亿吨', 'phosphate'],
    ['kaolinOre', '高岭土基础储量(矿石)', '万吨', 'clay'],
  ];
  const province = {};
  for (const [k, label, unit] of RES_COLS) province['res2016_' + k] = { label: label + '（2016年底）', unit, desc: '国家统计局《中国统计年鉴2017》表8-5/8-6（年鉴图片人工转录，已按全国合计校验）', values: {} };
  const provNational = {};
  for (const r of nbsRes) {
    if (r.region === '全国') { provNational.reserves = r; continue; }
    const ad = provAd(r.region); if (!ad) { failed.push('NBS 省名未匹配 ' + r.region); continue; }
    for (const [k] of RES_COLS) { const v = num(r[k]); if (v != null) province['res2016_' + k].values[ad] = v; }
  }
  province.saltOutput2023 = { label: '原盐产量（2023年，规上工业）', unit: '万吨', desc: '国家统计局《中国统计年鉴2024》表13-13 分地区主要工业产品产量（年鉴图片人工转录，已按全国合计校验）', values: {} };
  for (const r of nbsSalt) {
    if (r.region === '全国') { provNational.salt = r; continue; }
    const ad = provAd(r.region); if (!ad) { failed.push('NBS 省名未匹配 ' + r.region); continue; }
    const v = num(r.salt10kt); if (v != null) province.saltOutput2023.values[ad] = v;
  }
  // 储量按省内已知矿点（同矿种）得分摊到 hex；省内没有已知矿点则不摊（记入缺口）
  const allocHex = {};
  const unallocated = [];
  const ALLOC = [['ironOre', '铁矿基础储量摊分', '亿吨', ['ironOre'], 'iron'], ['copperMetal', '铜矿基础储量摊分(铜)', '万吨', ['copperMetal'], 'copper'],
    ['leadZincMetal', '铅+锌基础储量摊分(金属)', '万吨', ['leadMetal', 'zincMetal'], 'leadZinc'], ['bauxiteOre', '铝土矿基础储量摊分', '万吨', ['bauxiteOre'], 'aluminium'],
    ['manganeseOre', '锰矿基础储量摊分', '万吨', ['manganeseOre'], 'manganese'], ['phosphateOre', '磷矿基础储量摊分', '亿吨', ['phosphateOre'], 'phosphate'],
    ['titaniumIlmenite', '原生钛铁矿基础储量摊分', '万吨', ['titaniumIlmenite'], 'titanium'], ['vanadium', '钒矿基础储量摊分', '万吨', ['vanadium'], 'vanadium']];
  // 摊分分三级：① 省内同矿种矿点；② 省内伴生/相关矿种矿点（钒钛磁铁矿：钒↔钛↔铁；锰→铁；磷→钾；铜↔铅锌）；
  // ③ 省内任意金属/非金属矿点得分。②③ 的省份记入 stats.reserveAllocation，并在字段 desc 里写明比例。
  const RELATED = { iron: ['vanadium', 'titanium', 'manganese'], vanadium: ['titanium', 'iron'], titanium: ['vanadium', 'iron'], manganese: ['iron'],
    phosphate: ['potash'], copper: ['leadZinc', 'gold', 'molybdenum'], leadZinc: ['copper', 'silver'], aluminium: [] };
  const reserveAllocation = {};
  const provNm = (ad) => Object.keys(provByName).find((n) => provByName[n] === ad);
  for (const [k, label, unit, cols, g] of ALLOC) {
    const arr = mk();
    const log = { sameGroup: 0, related: 0, anyMineral: 0, none: 0, fallback: [] };
    for (const ad of Object.keys(provByName).map((n) => provByName[n])) {
      const v = cols.reduce((s, c) => s + (province['res2016_' + c].values[ad] || 0), 0);
      if (!v) continue;
      const pick = (fn) => { const hs = []; for (let h = 0; h < N; h++) if (String(grid.hexes[h].prov) === ad && groupScore[h]) { const w = fn(groupScore[h]); if (w > 0) hs.push([h, w]); } return hs; };
      const tiers = [
        ['sameGroup', (gs) => gs[g] || 0],
        ['related', (gs) => RELATED[g].reduce((s, x) => s + (gs[x] || 0), 0)],
        ['anyMineral', (gs) => Object.entries(gs).reduce((s, [x, w]) => s + (x === 'stone' || x === 'salt' ? 0 : w), 0)],
      ];
      let done = false;
      for (const [tier, fn] of tiers) {
        const hs = pick(fn); const tot = hs.reduce((s, x) => s + x[1], 0);
        if (!tot) continue;
        for (const [h, w] of hs) arr[h] += v * w / tot;
        log[tier] += v;
        if (tier !== 'sameGroup') log.fallback.push(`${provNm(ad)} ${+v.toFixed(2)}${unit}（${tier === 'related' ? '相关矿种' : '任意矿点'}）`);
        done = true; break;
      }
      if (!done) { log.none += v; unallocated.push(`${label}: ${provNm(ad)} ${+v.toFixed(2)}${unit}`); }
    }
    const total = log.sameGroup + log.related + log.anyMineral + log.none;
    const pct = (x) => +(100 * x / total).toFixed(1);
    reserveAllocation[k] = { total: +total.toFixed(2), unit, pctSameGroup: pct(log.sameGroup), pctRelated: pct(log.related), pctAnyMineral: pct(log.anyMineral), pctUnallocated: pct(log.none), fallbackProvinces: log.fallback };
    allocHex[k] = { label, unit, arr, alloc: reserveAllocation[k] };
  }
  console.log('reserveAllocation', JSON.stringify(reserveAllocation, null, 1));

  // ---------------------------------------------------------------- 县 / 市 / 省 表
  const countyCols = { mineralSites: {}, majorSites: {}, mineralScore: {}, processingPlants: {}, osmQuarries: {} };
  const countyCat = Object.fromEntries(Object.keys(CATS).filter((c) => c !== 'stone').map((c) => [c, {}]));
  const inc = (o, k, v = 1) => { o[k] = (o[k] || 0) + v; };
  for (const s of deposits) {
    inc(countyCols.mineralSites, s.county); inc(countyCols.mineralScore, s.county, s.score); if (s.major) inc(countyCols.majorSites, s.county);
    const cats = new Set(s.groups.filter((g) => GROUPS[g]).map((g) => GROUPS[g][1]));
    for (const c of cats) if (countyCat[c]) inc(countyCat[c], s.county);
  }
  for (const s of plants) inc(countyCols.processingPlants, s.county);
  for (const q of osmQuarry) { const ad = locate(q.lon, q.lat); if (ad) inc(countyCols.osmQuarries, ad); }
  const toCity = (o) => { const out = {}; for (const [ad, v] of Object.entries(o)) { const u = counties.byAdcode[ad]; if (u) inc(out, String(u.city), v); } return out; };
  const toProv = (o) => { const out = {}; for (const [ad, v] of Object.entries(o)) { const u = counties.byAdcode[ad]; if (u) inc(out, String(u.prov), v); } return out; };
  const LBL = { mineralSites: ['矿山/矿床点数（去重）', '处'], majorSites: ['大型/主要矿山矿床数', '处'], mineralScore: ['矿产得分', '分'], processingPlants: ['冶炼/加工厂数', '处'], osmQuarries: ['OSM 采石场/矿井（未标矿种）', '处'] };
  const county = {}, city = {};
  for (const [k, o] of Object.entries(countyCols)) {
    county[k] = { label: LBL[k][0], unit: LBL[k][1], values: o };
    city[k] = { label: LBL[k][0], unit: LBL[k][1], values: toCity(o) };
    province[k] = { label: LBL[k][0], unit: LBL[k][1], values: toProv(o) };
  }
  for (const [c, o] of Object.entries(countyCat)) {
    const k = 'sites_' + c;
    county[k] = { label: CATS[c] + ' 点数', unit: '处', values: o };
    city[k] = { label: CATS[c] + ' 点数', unit: '处', values: toCity(o) };
    province[k] = { label: CATS[c] + ' 点数', unit: '处', values: toProv(o) };
  }

  // ---------------------------------------------------------------- 输出
  const nul = (arr) => roundArr(Array.from(arr, (v, i) => (isLand[i] ? v : null)), 3);
  const hex = {
    mineralSites: { label: '矿山/矿床点数', unit: '处', desc: '去重后的非能源矿山、矿床、矿点（USGS/MRDS/Wikidata/OSM 命名矿山/名石产地），不含冶炼厂与未标矿种采石场', values: nul(sitesTot) },
    mineralScore: { label: '矿产得分', unit: '分', desc: '每个矿点 1 分；在产 +1；大型/主要矿床(USGS 主要矿山、OFR2005 主要矿床、矿石量≥50 Mt、MRDS 大型) +3；MRDS 中型 +1；单点上限 5', values: nul(scoreTot) },
    majorSites: { label: '大型/主要矿山矿床', unit: '处', desc: '见 mineralScore 的“大型/主要”口径', values: nul(majorTot) },
    processingPlants: { label: '冶炼/精炼/加工厂', unit: '处', desc: 'USGS OFR 2026-1018 表5 + OFR 2010-1254(2007) + MRDS Plant', values: nul(plantsTot) },
    osmQuarries: { label: 'OSM 采石场/矿井（未标矿种）', unit: '处', desc: 'OpenStreetMap landuse=quarry / man_made=mineshaft|adit 中未能识别矿种的要素（多为石料、砂石）', values: nul(quarries) },
    saltworks: { label: '盐田/盐场要素', unit: '个', desc: 'OpenStreetMap landuse=salt_pond / industrial=salt 要素数（多边形个数，不是盐场个数）', values: nul(saltworks) },
  };
  for (const [c, lab] of Object.entries(CATS)) {
    hex['sites_' + c] = { label: lab + ' 点数', unit: '处', desc: c === 'stone' ? 'OSM 采石场（未标或标为石料/砂石）' : '含该大类矿种的去重矿点数（一个矿点可同时属多类）', values: nul(catCount[c]) };
  }
  for (const [k, { label, unit, arr, alloc }] of Object.entries(allocHex)) {
    const fb = alloc.pctRelated + alloc.pctAnyMineral;
    hex['res2016_' + k] = { label, unit, desc: `《中国统计年鉴2017》分省基础储量（2016年底），按省内同矿种已知矿点得分比例摊到格子；省内没有同矿种矿点时退而按相关矿种（${alloc.pctRelated}%）或任意矿点得分（${alloc.pctAnyMineral}%）摊分${alloc.fallbackProvinces.length ? '：' + alloc.fallbackProvinces.join('；') : ''}；未摊 ${alloc.pctUnallocated}%。为示意性分布，不是实测储量`, values: nul(arr), allocation: alloc };
  }
  // 台湾的 OSM 若没取到，OSM 派生字段在台湾格子置 null（无数据≠没有采石场）
  if (!twOsm) for (const k of ['osmQuarries', 'saltworks', 'sites_stone']) hex[k].values = hex[k].values.map((v, i) => (String(grid.hexes[i].prov || '').startsWith('71') ? null : v));

  const zhGroups = (gs) => gs.filter((g) => GROUPS[g]).map((g) => GROUPS[g][0]).join('、') || '未知矿种';
  const points = [];
  for (const s of sites) {
    points.push({ kind: s.kind === 'plant' ? 'mineral_plant' : 'mine', name: s.nameZh || s.name, lon: +s.lon.toFixed(4), lat: +s.lat.toFixed(4), hex: s.hex,
      props: { county: s.county, commodityZh: zhGroups(s.groups), groups: s.groups, commodity: s.commodity || null, tier: s.tier, score: s.score, sources: s.src, locConflict: s.locConflict || undefined, nameConflict: s.nameConflict || undefined,
        nameEn: s.nameZh ? s.name : undefined, alt: s.alt.length ? [...new Set(s.alt)].slice(0, 4) : undefined, ...Object.fromEntries(Object.entries(s.props).filter(([, v]) => v != null && v !== '')) } });
  }
  // 命名的 OSM 采石场作为点（未命名的只计数）
  for (const q of osmQuarry) if (q.name) points.push({ kind: 'quarry', name: q.name, lon: +q.lon.toFixed(4), lat: +q.lat.toFixed(4), hex: hexOfLonLat(q.lon, q.lat), props: { osm: q.id, resource: q.resource || undefined } });
  for (const p of saltPonds) if (p.name && /盐场|盐田|盐厂|盐矿/.test(p.name)) points.push({ kind: 'saltworks', name: p.name, lon: +p.lon.toFixed(4), lat: +p.lat.toFixed(4), hex: hexOfLonLat(p.lon, p.lat), props: { osm: p.id } });

  const SOURCES = [
    { name: 'Production of Mineral Commodities and Geospatial Map of the Mineral Industries and Related Infrastructure of China (OFR 2026-1018), Table 5', publisher: 'USGS', url: 'https://pubs.usgs.gov/publication/ofr20261018/full', license: 'Public domain (US Gov)', year: '2026', retrieved: TODAY },
    { name: 'Mineral Facilities of Asia and the Pacific, 2007 (OFR 2010-1254)', publisher: 'USGS', url: 'https://pubs.usgs.gov/of/2010/1254/', license: 'Public domain (US Gov)', year: '2007', retrieved: TODAY },
    { name: 'Mineral Resources Data System (MRDS)', publisher: 'USGS', url: 'https://mrdata.usgs.gov/mrds/', license: 'Public domain (US Gov)', year: '2011 (frozen)', retrieved: TODAY },
    { name: 'Major Mineral Deposits of the World (OFR 2005-1294)', publisher: 'USGS', url: 'https://mrdata.usgs.gov/major-deposits/', license: 'Public domain (US Gov)', year: '2005', retrieved: TODAY },
    { name: 'USGS global deposit-type databases: porphyry Cu, sediment-hosted Zn-Pb, sediment-hosted Cu, VMS, carbonatites, REE, potash, phosphate', publisher: 'USGS', url: 'https://mrdata.usgs.gov/', license: 'Public domain (US Gov)', year: '2002–2010', retrieved: TODAY },
    { name: 'Wikidata: mines (Q820477 及子类) in China with coordinates', publisher: 'Wikimedia', url: 'https://query.wikidata.org/', license: 'CC0', year: '2026', retrieved: TODAY },
    { name: 'OpenStreetMap: landuse=quarry, man_made=mineshaft/adit, resource=*, landuse=salt_pond', publisher: 'OpenStreetMap contributors', url: 'https://overpass-api.de/', license: 'ODbL 1.0', year: '2026', retrieved: TODAY },
    { name: '中国统计年鉴2017 表8-5、8-6 分地区主要矿产基础储量(2016年)', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/ndsj/2017/indexch.htm', license: '政府公开数据', year: '2016', retrieved: TODAY },
    { name: '中国统计年鉴2024 表13-13 分地区主要工业产品产量（原盐，2023年）', publisher: '国家统计局', url: 'https://www.stats.gov.cn/sj/ndsj/2024/indexch.htm', license: '政府公开数据', year: '2023', retrieved: TODAY },
    { name: '中文维基百科：名玉/印石/砚石条目摘要（核对产地）', publisher: 'Wikipedia', url: 'https://zh.wikipedia.org/', license: 'CC BY-SA 4.0', year: '2026', retrieved: TODAY },
  ];
  const layer = {
    id: 'mining', title: '非能源矿产', year: '2007–2026（点位）；2016（分省储量）；2023（原盐产量）', sources: SOURCES,
    hex, county, city, province, points,
    civ: {
      note: '每格取已知矿点得分最高的矿种（战略资源×1.3、奢侈×1.15、加成×1）；石料至少需 3 处采石场；只在有真实矿点/采石场/盐田的格子给资源。',
      resources: Object.fromEntries(Object.entries(CIV).map(([c, [zh, type, gs]]) => [c, { label: zh, type, groups: gs, hexes: civCount[c] || 0 }])),
      hexResource: civHex,
      production: '生产力建议：mineralScore（每分≈+0.25 生产力）与 processingPlants（工业区加成）',
      groups: Object.fromEntries(Object.entries(GROUPS).map(([g, [zh, cat]]) => [g, { label: zh, cat }])),
      categories: CATS,
    },
    stats: { sourceRecords: srcCount, droppedOutsideChina: dropped, locConflictFlagged: provMismatch, nameConflictFlagged: nameConflict, mergeLog, osmTaiwanIncluded: twOsm, reserveAllocation, sites: sites.length, deposits: deposits.length, plants: plants.length, osmQuarriesUnnamed: osmQuarry.length, saltPonds: saltPonds.length, stonesVerified: stoneOk, unallocatedReserves: unallocated, failed, national: provNational },
  };
  const f = writeLayer('mining', layer);
  console.log('wrote', f, (fs.statSync(f).size / 1e6).toFixed(2), 'MB');
  console.log('srcCount', srcCount);
  console.log('civ', civCount);
  console.log('unallocated', unallocated);
  console.log('failed', failed);
}
main().catch((e) => { console.error(e); process.exit(1); });
