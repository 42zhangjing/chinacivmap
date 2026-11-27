// cities 领域主脚本：读取 raw/cities 下的缓存，生成 data/layers/cities.json（城市点 + 地级/县级表格列 + hex 列），
// 然后调用 cities-districts.mjs 根据各图层证据推导《文明》城区。
// 先运行 node pipeline/cities-fetch.mjs 下载原始数据。
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import XLSX from 'xlsx';
import AdmZip from 'adm-zip';
import { loadGrid, loadCounties, hexOfLonLat, landHexOfLonLat, writeLayer, roundArr, ROOT } from '../lib/grid.mjs';
import { RAW, rawPath, haveRaw, readRaw, wdCode, infoboxNicknames, infoboxHQ } from './cities-util.mjs';
import { parseTables, cleanText } from './economy-wikitables.mjs';
import { pdfLines } from './cities-pdf.mjs';
import { NICKNAMES } from './cities-curated.mjs';

const G = loadGrid();
const C = loadCounties();
const TODAY = '2026-11-26';
const gaps = [];
const log = (...a) => console.log(...a);

// ───────────────────────── 名称工具 ─────────────────────────
const PROV_SHORT = {};
for (const c of Object.values(C.cities)) PROV_SHORT[c.prov] = c.provName.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '');
export function shortName(n) {
  let s = String(n).replace(/特别行政区$/, '');
  s = s.replace(/((?:[\u4e00-\u9fff]{1,5}?族)+)?自治(州|县|旗)$/, '');
  s = s.replace(/(林区|地区|市|盟|县|区|旗)$/, '');
  return s.length >= 2 ? s : String(n);
}
const cityList = Object.values(C.cities).map((c) => ({ ...c, code: String(c.adcode), short: shortName(c.name) }));
const cityByCode = Object.fromEntries(cityList.map((c) => [c.code, c]));
const cityByName = {};
for (const c of cityList) { cityByName[c.name] = c; }
const countyList = Object.values(C.byAdcode).filter((u) => u.level !== 'province').map((u) => ({ ...u, code: String(u.adcode), cityCode: String(u.city), short: shortName(u.name) }));
const countyByCityAndName = {};
for (const u of countyList) countyByCityAndName[u.cityCode + '|' + u.name] = u;

// 在文本中找所属地级单位：优先地级全名 > 地级简称 > 县级全名 > 县级简称；同级取最靠前的位置。provs 可限定省份。
export function matchCity(text, { provs = null, allowCountyShort = true } = {}) {
  const t = String(text || '');
  const inProv = (p) => !provs || provs.includes(p);
  const best = (cands) => {
    let b = null;
    for (const [key, c, lvl] of cands) {
      const i = t.indexOf(key);
      if (i < 0) continue;
      if (!b || i < b.i || (i === b.i && key.length > b.key.length)) b = { i, key, c, lvl };
    }
    return b;
  };
  const tiers = [
    cityList.filter((c) => inProv(c.prov)).map((c) => [c.name, c, 'city']),
    cityList.filter((c) => inProv(c.prov) && c.short !== c.name).map((c) => [c.short, c, 'cityShort']),
    countyList.filter((u) => inProv(u.prov) && u.name.length >= 3).map((u) => [u.name, cityByCode[u.cityCode], 'county', u]),
  ];
  if (allowCountyShort) tiers.push(countyList.filter((u) => inProv(u.prov) && u.short.length >= 2 && u.short !== u.name).map((u) => [u.short, cityByCode[u.cityCode], 'countyShort', u]));
  for (const cands of tiers) {
    const b = best(cands.map((x) => [x[0], x[3] ? { city: x[1], county: x[3] } : { city: x[1] }, x[2]]));
    if (b) return { city: b.c.city, county: b.c.county || null, key: b.key, level: b.lvl };
  }
  return null;
}
const provCodeByShort = Object.fromEntries(Object.entries(PROV_SHORT).map(([k, v]) => [v, +k]));
function provFromText(t) {
  for (const [s, code] of Object.entries(provCodeByShort)) if (String(t || '').includes(s)) return code;
  return null;
}

// ───────────────────────── 1. 城市中心点 ─────────────────────────
const dataV = {};
for (const f of fs.readdirSync(path.join(ROOT, 'raw/boundaries'))) {
  if (!f.endsWith('_full.json')) continue;
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'raw/boundaries', f), 'utf8'));
  for (const ft of j.features || []) {
    const p = ft.properties || {};
    if (!p.adcode) continue;
    const ad = String(p.adcode);
    // 省级文件里的子要素优先（行政中心 center 更可靠）
    if (!dataV[ad] || f === `${p.parent?.adcode}_full.json`) dataV[ad] = { center: p.center, centroid: p.centroid, file: f };
  }
}
const wdFile = fs.readdirSync(rawPath('wikidata')).filter((f) => f.startsWith('prefectures-')).sort((a, b) => fs.statSync(rawPath('wikidata/' + b)).size - fs.statSync(rawPath('wikidata/' + a)).size)[0];
const wdRows = JSON.parse(readRaw('wikidata/' + wdFile)).results.bindings;
const WD = {};
for (const b of wdRows) {
  const code = b.code.value;
  const w = (WD[code] = WD[code] || { item: b.item.value.replace(/^.*\//, ''), label: b.label?.value, zhwiki: b.zhwiki?.value, enwiki: b.enwiki?.value, coord: null, pops: [] });
  if (b.coord && !w.coord) { const m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(b.coord.value); if (m) w.coord = [+m[1], +m[2]]; }
  if (b.pop) w.pops.push({ v: +b.pop.value, t: b.popTime?.value?.slice(0, 4) || null });
}
for (const w of Object.values(WD)) {
  const dated = w.pops.filter((p) => p.t).sort((a, b) => b.t - a.t);
  w.pop = dated[0] || w.pops[0] || null;
}

// ───────────────────────── 2. GeoNames 中心城区人口 ─────────────────────────
const gnZip = new AdmZip(rawPath('geonames/cities15000.zip'));
const gn = gnZip.readAsText('cities15000.txt').split('\n').map((l) => l.split('\t')).filter((r) => ['CN', 'HK', 'MO', 'TW'].includes(r[8]))
  .map((r) => ({ id: r[0], name: r[1], zh: r[3].split(',').filter((s) => /[\u4e00-\u9fff]/.test(s)), lat: +r[4], lon: +r[5], fcode: r[7], pop: +r[14], mod: r[18] }));
function distKm(a, b) {
  const R = 6371, dLat = (b[1] - a[1]) * Math.PI / 180, dLon = (b[0] - a[0]) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// ───────────────────────── 3. 城市分级（第一财经 2025） ─────────────────────────
const TIER_NAMES = ['一线城市', '新一线城市', '二线城市', '三线城市', '四线城市', '五线城市'];
const tier = {};
{
  const $ = cheerio.load(readRaw('tier/maigoo_733623.html'));
  $('script,style').remove();
  const s = $.text().replace(/\s+/g, ' ');
  const start = s.lastIndexOf('2025年一二三四五线城市划分名单 一线城市');
  const seg = s.slice(start, s.indexOf('推荐阅读', start));
  const re = /(一线城市|新一线城市|二线城市|三线城市|四线城市|五线城市)（(\d+)个）/g;
  const heads = [...seg.matchAll(re)];
  let total = 0;
  heads.forEach((h, k) => {
    const body = seg.slice(h.index + h[0].length, k + 1 < heads.length ? heads[k + 1].index : undefined);
    const names = body.split(' ').map((x) => x.trim()).filter((x) => x && x !== '城市' && x !== '/');
    if (names.length !== +h[2]) gaps.push(`城市分级 ${h[1]}：解析出 ${names.length} 个，原文 ${h[2]} 个`);
    for (const n of names) {
      const c = cityByName[n] || cityList.find((c) => c.short === shortName(n));
      if (!c) { gaps.push('城市分级：名称未匹配 ' + n); continue; }
      tier[c.code] = { tier: TIER_NAMES.indexOf(h[1]) + 1, tierName: h[1] };
      total++;
    }
  });
  // 排名 + 城市魅力指数（转载页只给出前 112 名）
  const rk = s.slice(s.indexOf('排名 城市 级别 省份 城市魅力指数'), s.indexOf('加载更多'));
  for (const m of rk.matchAll(/(\d+) (\S+) (一线城市|新一线城市|二线城市|三线城市) (\S+) ([\d.]+)/g)) {
    const c = cityByName[m[2]];
    if (c && tier[c.code]) { tier[c.code].rank = +m[1]; tier[c.code].charm = +m[5]; }
  }
  log('tier: cities', total, 'ranked', Object.values(tier).filter((t) => t.rank).length);
}

// ───────────────────────── 4. 国家先进制造业集群 ─────────────────────────
function clusterField(n) {
  if (/集成电路|软件|物联网|电子|通信|计算|光电|显示|人工智能|信息技术|安防|智能语音|超高清|移动终端/.test(n)) return '新一代信息技术';
  if (/汽车|电池/.test(n)) return '新能源及智能网联汽车';
  if (/生物|医药|医疗|生命/.test(n)) return '生物医药及高端医疗器械';
  if (/纺织|服装|家居|乳|体育|家电/.test(n)) return '消费品';
  if (/光伏|煤化工|石化/.test(n)) return '能源化工';
  if (/材料|稀土|碳|磁性|特钢|有色|金属|超硬|铜/.test(n)) return '新材料';
  return '高端装备';
}
// 多城市/区域集群：按集群名中的地名缩写或区域名解读城市（缩写逐字对应地级市，见 sources/cities.md）
const CLUSTER_CITIES = {
  // 2022
  '成渝地区电子信息先进制造集群': ['成都市', '重庆市'],
  '京津冀生命健康集群': ['北京市', '天津市'],
  '温州市乐清电气集群': ['温州市'],
  '广州市高端医疗器械集群': ['深圳市', '广州市'], // 深圳市政府网称「深广高端医疗器械集群」
  '东莞市智能装备集群': ['广州市', '深圳市', '佛山市', '东莞市'], // 深圳市政府网称「广深佛莞智能装备集群」
  // 2024（名称缩写）
  '成德绵自凉航空航天集群': ['成都市', '德阳市', '绵阳市', '自贡市', '凉山彝族自治州'],
  '长三角（含江西）大飞机集群': ['上海市'],
  '青烟威船舶与海洋工程装备集群': ['青岛市', '烟台市', '威海市'],
  '金台丘陵山区农机装备集群': ['金华市', '台州市'],
  '潍临日智能农机装备集群': ['潍坊市', '临沂市', '日照市'],
  '京津冀安全应急装备集群': ['北京市', '天津市'],
  '衡长株潭特高压输变电装备集群': ['衡阳市', '长沙市', '株洲市', '湘潭市'],
  '浙东工业母机集群': ['宁波市'],
  '宝汉天工业母机集群': ['宝鸡市', '汉中市', '天水市'],
  '沈大工业母机集群': ['沈阳市', '大连市'],
  '京津冀新一代信息技术应用创新集群': ['北京市', '天津市'],
  '京津冀集成电路集群': ['北京市', '天津市'],
  '北京海淀人工智能集群': ['北京市'],
  '榆鄂宁现代煤化工集群': ['榆林市', '鄂尔多斯市', '银川市'],
  '大盘绿色石化集群': ['大连市', '盘锦市'],
  '金白兰武有色金属集群': ['金昌市', '白银市', '兰州市', '武威市'],
  '滇中稀贵金属集群': ['昆明市'],
  '郑南商许超硬材料集群': ['郑州市', '南阳市', '商丘市', '许昌市'],
  '鹰饶抚昌铜基新材料集群': ['鹰潭市', '上饶市', '抚州市', '南昌市'],
  '苏南特钢材料集群': [],
  '环杭州湾现代纺织服装集群': ['宁波市'],
  '成渝地区生物医药集群': ['成都市', '重庆市'],
  '绥哈大齐生物制造集群': ['绥化市', '哈尔滨市', '大庆市', '齐齐哈尔市'],
  '乌昌石光伏集群': ['乌鲁木齐市', '昌吉回族自治州', '石河子市'],
  '盐常宿淮光伏集群': ['盐城市', '常州市', '宿迁市', '淮安市'],
  '广深佛惠莞中智能网联新能源汽车集群': ['广州市', '深圳市', '佛山市', '惠州市', '东莞市', '中山市'],
  '京津冀智能网联新能源汽车集群': ['北京市', '天津市'],
  // 2026 公示（缩写）
  '上海人工智能集群': ['上海市'],
  '深广韶人工智能集群': ['深圳市', '广州市', '韶关市'],
  '杭甬人工智能集群': ['杭州市', '宁波市'],
  '杭甬绍台机器人集群': ['杭州市', '宁波市', '绍兴市', '台州市'],
  '宁苏常锡机器人集群': ['南京市', '苏州市', '常州市', '无锡市'],
  '深莞佛机器人集群': ['深圳市', '东莞市', '佛山市'],
  '芜合安宣智能网联新能源汽车集群': ['芜湖市', '合肥市', '安庆市', '宣城市'],
  '成渝地区智能网联新能源汽车集群': ['成都市', '重庆市'],
  '广深珠低空装备集群': ['广州市', '深圳市', '珠海市'],
  '浙东北低空装备集群': ['宁波市'],
  '景南九低空装备集群': ['景德镇市', '南昌市', '九江市'],
  '合芜蚌滁新型显示集群': ['合肥市', '芜湖市', '蚌埠市', '滁州市'],
  '福厦新型显示集群': ['福州市', '厦门市'],
  '苏宁锡新型显示集群': ['苏州市', '南京市', '无锡市'],
  '桂西南关键金属材料集群': [],
  '湘中南稀有金属新材料集群': [],
};
const CLUSTER_NOTE = {
  '长三角（含江西）大飞机集群': '名称未列城市，仅标注牵头的上海',
  '京津冀安全应急装备集群': '名称未列河北具体城市', '京津冀新一代信息技术应用创新集群': '名称未列河北具体城市',
  '京津冀集成电路集群': '名称未列河北具体城市', '京津冀智能网联新能源汽车集群': '名称未列河北具体城市', '京津冀生命健康集群': '名称未列河北具体城市',
  '浙东工业母机集群': '区域名；仅标注报道确认参与的宁波', '环杭州湾现代纺织服装集群': '区域名；仅标注报道确认参与的宁波', '浙东北低空装备集群': '区域名；仅标注报道确认参与的宁波',
  '滇中稀贵金属集群': '区域名；仅标注滇中核心昆明', '苏南特钢材料集群': '区域名；报道称「苏南五市」但未列名，未落到城市',
  '桂西南关键金属材料集群': '区域名，未落到城市', '湘中南稀有金属新材料集群': '区域名，未落到城市',
  '榆鄂宁现代煤化工集群': '「宁」解读为宁夏宁东基地（银川市灵武）', '乌昌石光伏集群': '「石」解读为石河子市（兵团）',
  '广州市高端医疗器械集群': '澎湃转载名；深圳市政府网作「深广高端医疗器械集群」', '东莞市智能装备集群': '澎湃转载名；深圳市政府网作「广深佛莞智能装备集群」',
};
const clusters = [];
{
  // 2022：澎湃新闻转载工信部公布的 45 个集群全名单
  const $ = cheerio.load(readRaw('miit/clusters2022_thepaper.html'));
  $('script,style').remove();
  const s = $.text().replace(/\s+/g, '');
  // 名单表格：「序号 + 集群名称」，名称前缀带参与城市（如「广州市、佛山市、惠州市超高清视频和智能家电集群」）
  const names = [];
  for (let i = 1, pos = s.indexOf('序号集群名称'); i <= 45 && pos >= 0; i++) {
    const p = s.indexOf(String(i), pos);
    if (p < 0) break;
    const end = s.indexOf('集群', p) + 2;
    names.push(s.slice(p + String(i).length, end));
    pos = end;
  }
  if (names.length !== 45) gaps.push(`2022 集群名单解析出 ${names.length} 个（应为 45）`);
  for (const n of names) clusters.push({ name: n, batch: '2022', status: '公布', src: 'https://m.thepaper.cn/baijiahao_20988380' });
  // 2024：中国政府网附件 PDF
  const lines = await pdfLines(rawPath('miit/clusters2024.pdf'));
  for (const l of lines) { const m = /^(\d+) (\S+集群)$/.exec(l.text); if (m) clusters.push({ name: m[2], batch: '2024', status: '公布', src: 'https://www.gov.cn/zhengce/zhengceku/202412/P020241216828680409717.pdf' }); }
  // 2026：公示名单（凤凰网转述，括号内为缩写城市组合）
  if (haveRaw('miit/clusters2024_ifeng.html')) {
    const $f = cheerio.load(readRaw('miit/clusters2024_ifeng.html')); $f('script,style').remove();
    const t = $f.text().replace(/\s+/g, ' ');
    const i = t.indexOf('此次最新公示的16个国家先进制造业集群');
    if (i >= 0) {
      const seg = t.slice(i, t.indexOf('从区域分布看', i));
      for (const m of seg.matchAll(/([^\s，、；。（）]+?)集群(\d)个（([^）]+)）/g)) for (const g of m[3].split(/[，,、]/)) clusters.push({ name: `${g}${m[1]}集群`, batch: '2026', status: '公示', src: 'https://news.ifeng.com/c/8xok7SSsZ0O' });
      for (const m of seg.matchAll(/另有([^。]+?)2个集群/g)) for (const g of m[1].split('、')) clusters.push({ name: g + '集群', batch: '2026', status: '公示', src: 'https://news.ifeng.com/c/8xok7SSsZ0O' });
    }
  }
  for (const k of clusters) {
    let cities = CLUSTER_CITIES[k.name];
    if (!cities) {
      // 名称前缀中的全部地级市名（「武汉市、襄阳市、十堰市、随州市汽车集群」「哈尔滨航空集群」）
      const cs = [];
      let rest = k.name;
      for (;;) {
        const c = cityList.filter((c) => rest.startsWith(c.name) || (c.short.length >= 2 && rest.startsWith(c.short))).sort((a, b) => b.name.length - a.name.length)[0];
        if (!c) break;
        cs.push(c.name);
        rest = rest.slice(rest.startsWith(c.name) ? c.name.length : c.short.length).replace(/^、/, '');
      }
      cities = cs.length ? cs : null;
    }
    if (!cities) { gaps.push('集群未能落到城市：' + k.name); cities = []; }
    k.cities = cities.map((n) => cityByName[n]?.code || countyList.find((u) => u.name === n)?.cityCode).filter(Boolean);
    k.field = clusterField(k.name);
    if (CLUSTER_NOTE[k.name]) k.note = CLUSTER_NOTE[k.name];
  }
  // 2026 公示中「成渝地区」的显示名修正
  log('clusters', clusters.length, clusters.filter((k) => k.batch === '2022').length, clusters.filter((k) => k.batch === '2024').length, clusters.filter((k) => k.batch === '2026').length);
}

// ───────────────────────── 5. 国家级经开区 / 高新区 / 新区 / 自贸片区 ─────────────────────────
const ZONE_OVERRIDE = {
  '中关村科技园区': '北京市', '东侨经济技术开发区': '宁德市', '辽东湾新区': '盘锦市', '金普新区': '大连市',
  '杨凌农业高新技术产业示范区': '咸阳市', '黄河三角洲农业高新技术产业示范区': '东营市', '武汉东湖新技术开发区': '武汉市',
  '上海张江高新技术产业开发区': '上海市', '上海紫竹高新技术产业开发区': '上海市', '苏州工业园区': '苏州市', '宁东能源化工基地': '银川市',
  '漕河泾新兴技术开发区': '上海市', '闵行经济技术开发区': '上海市', '虹桥经济技术开发区': '上海市', '金桥经济技术开发区': '上海市',
  '昆山经济技术开发区': '苏州市', '萧山经济技术开发区': '杭州市', '大亚湾经济技术开发区': '惠州市', '增城经济技术开发区': '广州市',
  '南沙经济技术开发区': '广州市', '温州经济技术开发区': '温州市', '洋浦经济开发区': '儋州市', '石河子经济技术开发区': '石河子市',
  '准东经济技术开发区': '昌吉回族自治州', '甘泉堡经济技术开发区': '乌鲁木齐市', '奎屯-独山子经济技术开发区': '伊犁哈萨克自治州',
  '库尔勒经济技术开发区': '巴音郭楞蒙古自治州', '格尔木昆仑经济技术开发区': '海西蒙古族藏族自治州', '拉萨经济技术开发区': '拉萨市',
  '燕郊高新技术产业开发区': '廊坊市', '源城高新技术产业开发区': '河源市', '璧山高新技术产业开发区': '重庆市', '荣昌高新技术产业开发区': '重庆市',
  '永川高新技术产业开发区': '重庆市', '仙桃高新技术产业开发区': '仙桃市', '潜江高新技术产业开发区': '潜江市', '昌吉高新技术产业开发区': '昌吉回族自治州',
  '兵团石河子高新技术产业开发区': '石河子市', '中山火炬高技术产业开发区': '中山市', '惠州仲恺高新技术产业开发区': '惠州市',
  '东莞松山湖高新技术产业开发区': '东莞市', '黄石大冶湖高新技术产业开发区': '黄石市', '攀枝花钒钛高新技术产业开发区': '攀枝花市',
  '莱芜高新技术产业开发区': '济南市', '莱芜经济技术开发区': '济南市', '巢湖经济开发区': '合肥市',
  // 名称不含地级/县级全名的：按园区所在区县人工对应（旅顺口区、宾县、苏州高新区浒墅关、章丘明水、南宁、儋州洋浦、西安阎良/长安、雄安、西宁）
  '旅顺经济技术开发区': '大连市', '宾西经济技术开发区': '哈尔滨市', '浒墅关经济技术开发区': '苏州市', '明水经济技术开发区': '济南市',
  '广西-东盟经济技术开发区': '南宁市', '海南洋浦经济开发区': '儋州市', '陕西航空经济技术开发区': '西安市', '陕西航天经济技术开发区': '西安市',
  '雄安高新技术产业开发区': '保定市', '青海高新技术产业开发区': '西宁市',
};
const zones = [];
function zoneCity(name, provCode) {
  if (ZONE_OVERRIDE[name]) return { city: cityByName[ZONE_OVERRIDE[name]] || cityList.find((c) => c.name === ZONE_OVERRIDE[name]) || null, how: 'override' };
  const m = matchCity(name.replace(/(经济技术开发区|经济开发区|高新技术产业开发区|高新技术产业园区|高技术产业开发区|台商投资区|新区)$/, '|'), { provs: provCode ? [provCode] : null });
  return m ? { city: m.city, county: m.county, how: m.level + ':' + m.key } : null;
}
{
  // 经开区：商务部外资司「开发区导航」名录（按省分组，232 个，2021-06）+ 维基百科列表中此后新增（2021 年以后批次）
  {
    const $ = cheerio.load(readRaw('zones/mofcom_etdz_list.html'));
    $('script,style').remove();
    let s = $.text().replace(/ /g, ' ').replace(/\s+/g, ' ');
    const s0 = s.indexOf('国家级经济技术开发区 232个');
    s = s.slice(s0, s.indexOf('边境经济合作区', s0 + 20));
    let prov = null;
    for (const tok of s.split('·').map((x) => x.trim()).filter(Boolean)) {
      const pm = /^(\S+?)\s+(\d+)个$/.exec(tok);
      if (pm) { prov = provCodeByShort[pm[1]] || null; continue; }
      if (!/区$/.test(tok) || tok.length > 30) continue;
      const zc = zoneCity(tok, prov);
      zones.push({ kind: 'etdz', name: tok, prov, year: null, city: zc?.city?.code || null, county: zc?.county?.code || null, how: zc?.how, src: 'https://wzs.mofcom.gov.cn/gjjjjjskfqhbjjjhzq/kfqdh/art/2022/art_437a75a109554c5db515361a33a66558.html' });
    }
    const w = JSON.parse(readRaw('wiki/zh_国家级经济技术开发区.json'));
    const $w = cheerio.load(w.parse.text['*']);
    $w('sup,style,.navbox,.reflist,.references').remove();
    $w('br').replaceWith(' ');
    $w('li,p,td,dd,div').each((i, e) => { $w(e).append(' '); });
    const t = $w.text().replace(/\s+/g, ' ');
    const have = new Set(zones.filter((z) => z.kind === 'etdz').map((z) => z.name));
    for (const mm of t.matchAll(/([一-鿿·\-－]{2,24}?(经济技术开发区|经济开发区))\s*(\d{4})(?:[.．](\d{1,2}))?/g)) {
      const y = +mm[3];
      if (y <= 2021 || have.has(mm[1])) continue;
      const zc = zoneCity(mm[1], null);
      zones.push({ kind: 'etdz', name: mm[1], year: y, city: zc?.city?.code || null, county: zc?.county?.code || null, how: zc?.how, src: 'https://zh.wikipedia.org/wiki/%E5%9B%BD%E5%AE%B6%E7%BA%A7%E7%BB%8F%E6%B5%8E%E6%8A%80%E6%9C%AF%E5%BC%80%E5%8F%91%E5%8C%BA' });
      have.add(mm[1]);
    }
  }
  // 高新区：维基百科表格（含省份）
  const h = JSON.parse(readRaw('wiki/zh_国家高新技术产业开发区.json'));
  const T = parseTables(h.parse.text['*']).find((t) => t.header.some((x) => /高新技术产业开发区名称/.test(x)));
  let curProv = null;
  for (const r of T.rows) {
    const cells = r.filter((x) => x != null && x !== '');
    if (cells.length === 1 && /(省|市|自治区)$/.test(cells[0])) { curProv = cells[0]; continue; }
    let prov, name, date;
    if (cells.length >= 4) { [, prov, name, date] = cells; curProv = prov; } else { [, name, date] = cells; prov = curProv; }
    if (!name || !/区|园/.test(name)) continue;
    const pc = provCodeByShort[String(prov).replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区)$/, '')] || null;
    const zc = zoneCity(name, pc);
    zones.push({ kind: 'hitech', name, year: +(String(date).match(/\d{4}/) || [0])[0] || null, city: zc?.city?.code || null, county: zc?.county?.code || null, how: zc?.how, src: 'https://zh.wikipedia.org/wiki/%E5%9B%BD%E5%AE%B6%E7%BA%A7%E9%AB%98%E6%96%B0%E6%8A%80%E6%9C%AF%E4%BA%A7%E4%B8%9A%E5%BC%80%E5%8F%91%E5%8C%BA' });
  }
  // 自贸试验区片区
  const f = JSON.parse(readRaw('wiki/zh_中国自由贸易试验区.json'));
  const FT = parseTables(f.parse.text['*'])[0];
  for (const r of FT.rows) {
    const [batch, name, pieces] = r;
    if (!/自由贸易试验区/.test(name || '')) continue;
    const pc = provFromText(name.replace(/中国|自由贸易试验区|[（）()]/g, ''));
    for (const piece of String(pieces).split(/\s+/).filter(Boolean)) {
      const m = matchCity(piece, { provs: pc ? [pc] : null });
      let city = m?.city || null;
      if (!city && pc && cityByCode[String(pc)]) city = cityByCode[String(pc)]; // 直辖市
      zones.push({ kind: 'ftz', name: name + '·' + piece, year: +(String(batch).match(/\d{4}/) || [0])[0] || null, city: city?.code || null, county: m?.county?.code || null, how: m ? m.level + ':' + m.key : (city ? 'municipality' : null), src: 'https://zh.wikipedia.org/wiki/%E4%B8%AD%E5%9B%BD%E8%87%AA%E7%94%B1%E8%B4%B8%E6%98%93%E8%AF%95%E9%AA%8C%E5%8C%BA' });
    }
  }
  for (const z of zones) if (!z.city) gaps.push(`开发区未能落到城市：${z.kind} ${z.name}`);
  log('zones', zones.length, 'etdz', zones.filter((z) => z.kind === 'etdz').length, 'hitech', zones.filter((z) => z.kind === 'hitech').length, 'ftz', zones.filter((z) => z.kind === 'ftz').length, 'unmatched', zones.filter((z) => !z.city).length);
}

// 国家级身份：在对应维基页面正文中核实候选城市名出现（页面即来源）
const DESIGNATIONS = {
  nationalCentral: { page: 'zh_国家中心城市', label: '国家中心城市', cands: ['北京市', '天津市', '上海市', '广州市', '重庆市', '成都市', '武汉市', '郑州市', '西安市'] },
  subProvincial: { page: 'zh_副省级市', label: '副省级市', cands: ['广州市', '武汉市', '哈尔滨市', '沈阳市', '成都市', '南京市', '西安市', '长春市', '济南市', '杭州市', '大连市', '青岛市', '深圳市', '厦门市', '宁波市'] },
  separatePlan: { page: 'zh_计划单列市', label: '计划单列市', cands: ['大连市', '青岛市', '宁波市', '厦门市', '深圳市'] },
};
const NEW_AREAS = { 浦东新区: ['上海市'], 滨海新区: ['天津市'], 两江新区: ['重庆市'], 舟山群岛新区: ['舟山市'], 兰州新区: ['兰州市'], 南沙新区: ['广州市'], 西咸新区: ['西安市', '咸阳市'], 贵安新区: ['贵阳市', '安顺市'], 西海岸新区: ['青岛市'], 金普新区: ['大连市'], 天府新区: ['成都市', '眉山市'], 湘江新区: ['长沙市'], 江北新区: ['南京市'], 福州新区: ['福州市'], 滇中新区: ['昆明市'], 哈尔滨新区: ['哈尔滨市'], 长春新区: ['长春市'], 赣江新区: ['南昌市', '九江市'], 雄安新区: ['保定市'] };
const designation = {};
{
  const pageText = (p) => { const j = JSON.parse(readRaw('wiki/' + p + '.json')); const $ = cheerio.load(j.parse.text['*']); $('style,.navbox,.reflist,.references').remove(); return { t: $.text(), url: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(j.parse.title) }; };
  for (const [k, d] of Object.entries(DESIGNATIONS)) {
    const { t, url } = pageText(d.page);
    for (const n of d.cands) {
      if (!t.includes(n) && !t.includes(shortName(n))) { gaps.push(`${d.label}：页面中未找到 ${n}，未收录`); continue; }
      (designation[cityByName[n].code] = designation[cityByName[n].code] || []).push({ k, label: d.label, src: url });
    }
  }
  const { t, url } = pageText('zh_国家级新区');
  for (const [area, cs] of Object.entries(NEW_AREAS)) {
    if (!t.includes(area.replace(/新区$/, ''))) { gaps.push('国家级新区：页面中未找到 ' + area); continue; }
    for (const n of cs) (designation[cityByName[n].code] = designation[cityByName[n].code] || []).push({ k: 'newArea', label: '国家级新区·' + area, src: url });
  }
}

// 省会（Wikidata 省级单位 P36）
const capitals = new Set();
{
  const f = fs.readdirSync(rawPath('wikidata')).find((f) => f.startsWith('capitals-'));
  for (const b of JSON.parse(readRaw('wikidata/' + f)).results.bindings) {
    const code = (b.capCode?.value || '').replace(/\s/g, '');
    if (code.length === 4) capitals.add(code + '00');
  }
}

const conv = haveRaw('zhconv.json') ? JSON.parse(readRaw('zhconv.json')) : {};
const toHans = (s) => conv.hans?.[s] || s;
const variantsOf = (s) => [s, conv.hant?.[s], conv.hk?.[s], conv.tw?.[s]].filter(Boolean);
const wikiUrl = (t) => 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(t.replace(/ /g, '_'));
// 世界 500 强公司条目（cities-fetch.mjs fortunewiki）
const fortuneWikiMap = haveRaw('fortune_wiki_map.json') ? JSON.parse(readRaw('fortune_wiki_map.json')) : {};
const fortunePages = {};
const fortuneSearch = haveRaw('fortune_search_map.json') ? JSON.parse(readRaw('fortune_search_map.json')) : {};
for (const f of fs.readdirSync(rawPath('citywiki')).filter((f) => f.startsWith('fortune'))) for (const p of JSON.parse(readRaw('citywiki/' + f)).query.pages || []) if (!p.missing) fortunePages[p.title] = p.revisions?.[0]?.slots?.main?.content || '';

// ───────────────────────── 7. A 股上市公司 ─────────────────────────
const listed = [];
{
  const em = {};
  for (const f of fs.readdirSync(rawPath('listed')).filter((f) => f.startsWith('em_orginfo_'))) {
    const j = JSON.parse(readRaw('listed/' + f));
    for (const r of j.result?.data || []) em[r.SECUCODE.split('.')[0] + '.' + r.SECUCODE.split('.')[1]] = r;
  }
  const locate = (addr, provHint) => {
    const pc = provHint || provFromText(addr);
    const a2 = String(addr || '').replace(/雄安新区/g, '保定市雄安新区');
    const m = matchCity(a2, { provs: pc ? [pc] : null, allowCountyShort: false }) || (pc ? matchCity(a2, { provs: [pc], allowCountyShort: true }) : null);
    if (m) return m;
    if (pc && cityByCode[String(pc)]) return { city: cityByCode[String(pc)], county: null, level: 'municipality' };
    return null;
  };
  const countyIn = (cityCode, addr) => {
    const us = countyList.filter((u) => u.cityCode === cityCode);
    let b = null;
    for (const u of us) { const i = addr.indexOf(u.name); if (i >= 0 && (!b || i < b.i)) b = { i, u }; }
    return b?.u || null;
  };
  // 深交所（官方城市列）
  const wb = XLSX.readFile(rawPath('listed/szse_a.xlsx'));
  for (const r of XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])) {
    const get = (k) => { const key = Object.keys(r).find((x) => x.replace(/\s/g, '') === k); return key ? String(r[key]).trim() : ''; };
    const code = get('A股代码'), addr = get('注册地址'), prov = get('省份'), city = get('城市');
    const pc = provCodeByShort[prov.replace(/(省|市|自治区)$/, '')] || provFromText(addr);
    let m = city ? locate(city + ' ' + addr, pc) : locate(addr, pc);
    const cc = m?.city?.code || null;
    listed.push({ code, ex: 'SZ', board: get('板块'), name: get('A股简称'), ind: get('所属行业').slice(0, 1), city: cc, county: m?.county?.code || (cc ? countyIn(cc, addr)?.code : null) || null, addr });
  }
  // 上交所（官方名单 + 东方财富注册地址）
  for (const f of fs.readdirSync(rawPath('listed')).filter((f) => f.startsWith('sse_'))) {
    const j = JSON.parse(readRaw('listed/' + f));
    for (const r of j.pageHelp.data) {
      const e = em[r.A_STOCK_CODE + '.SH'];
      const addr = e?.REG_ADDRESS || '';
      const m = locate(addr || r.FULL_NAME, +r.AREA_NAME || null);
      const cc = m?.city?.code || null;
      listed.push({ code: r.A_STOCK_CODE, ex: 'SH', board: f.includes('star') ? '科创板' : '主板', name: r.SEC_NAME_CN, ind: r.CSRC_CODE || '', city: cc, county: m?.county?.code || (cc && addr ? countyIn(cc, addr)?.code : null) || null, addr });
    }
  }
  // 北交所（东方财富行情列表 + 注册地址）
  for (const f of fs.readdirSync(rawPath('listed')).filter((f) => f.startsWith('bse_clist_'))) {
    const j = JSON.parse(readRaw('listed/' + f));
    for (const r of j.data?.diff || []) {
      const e = em[r.f12 + '.BJ'];
      const addr = e?.REG_ADDRESS || '';
      const m = addr ? locate(addr, provCodeByShort[e?.PROVINCE] || null) : null;
      const cc = m?.city?.code || null;
      listed.push({ code: r.f12, ex: 'BJ', board: '北交所', name: r.f14, ind: '', city: cc, county: m?.county?.code || (cc && addr ? countyIn(cc, addr)?.code : null) || null, addr });
    }
  }
  const un = listed.filter((x) => !x.city);
  log('listed', listed.length, 'SZ', listed.filter((x) => x.ex === 'SZ').length, 'SH', listed.filter((x) => x.ex === 'SH').length, 'BJ', listed.filter((x) => x.ex === 'BJ').length, 'unlocated', un.length);
  if (un.length) gaps.push(`A 股上市公司 ${un.length} 家未能定位到地级单位（多为注册地在境外/开曼）：` + un.slice(0, 15).map((x) => x.name).join('、'));
}

// ───────────────────────── 6. 世界 500 强总部 ─────────────────────────
const fortune = [];
if (!haveRaw('fortune_hq_candidates.json')) gaps.push('世界500强总部：fortune_hq_candidates.json 不存在（先运行 cities-fetch.mjs fortunehq）');
else {
  const { found, hq } = JSON.parse(readRaw('fortune_hq_candidates.json'));
  const byItem = {};
  for (const b of hq) {
    const id = b.item.value.replace(/^.*\//, '');
    const x = (byItem[id] = byItem[id] || { label: b.itemLabel?.value, hq: b.hqLabel?.value, codes: new Set(), country: b.country?.value?.replace(/^.*\//, '') });
    if (b.code) x.codes.add(b.code.value);
  }
  const FORTUNE_HQ_OVERRIDE = JSON.parse(fs.readFileSync(path.join(ROOT, 'pipeline/cities-fortune-overrides.json'), 'utf8'));
  for (const f of Object.values(found)) {
    let res = null, wdRes = null;
    const ov = FORTUNE_HQ_OVERRIDE[f.zh];
    // (1) zh.wikipedia 公司条目信息框总部字段（条目名按公司名几种写法 + cities-fortune-overrides.json 指定条目名）
    {
      const core = f.zh.replace(/(集团|股份)?有限(责任)?公司$/, '').replace(/[()（）]/g, '');
      for (const t of [f.zh, core, core + '集团', f.zh.replace(/有限(责任)?公司$/, ''), ov?.wiki].filter(Boolean)) {
        const title = fortuneWikiMap[t];
        if (!title || !fortunePages[title]) continue;
        const h = infoboxHQ(fortunePages[title]);
        if (!h) continue;
        const v = toHans(h.value);
        const pc = provFromText(v);
        const mm = matchCity(v, { provs: pc ? [pc] : null, allowCountyShort: false }) || (/台湾|臺灣|台北|新北|新竹|桃园|台中|高雄/.test(v) ? { city: cityByCode['710000'] } : null) || (/香港/.test(v) ? { city: cityByCode['810000'] } : null);
        if (mm?.city) { res = { city: mm.city.code, how: 'zhwiki-infobox:' + h.field, src: wikiUrl(title), hq: v.slice(0, 40) }; break; }
      }
    }
    // (2) Wikidata P159（与 (1) 不一致时记入缺口供复核）
    for (const id of f.candidates) {
      if (wdRes) break;
      const x = byItem[id];
      if (!x || !x.codes.size) continue;
      // 名称须相近：候选条目中文标签与公司名互相包含
      const lab = (x.label || '').replace(/(集团|股份)?有限(责任)?公司$/, '');
      const core = f.zh.replace(/(集团|股份)?有限(责任)?公司$/, '');
      if (!lab || !(core.includes(lab) || lab.includes(core))) continue;
      const codes = [...x.codes].map((c) => c.replace(/\s/g, ''));
      // 取最长（最具体）的区划码对应的地级单位
      codes.sort((a, b) => b.length - a.length);
      const pref = codes.map((c) => (c.length >= 4 ? c.slice(0, 4) + '00' : c.padEnd(6, '0'))).find((c) => cityByCode[c]) || codes.map((c) => c.slice(0, 2) + '0000').find((c) => cityByCode[c]);
      if (pref) wdRes = { city: pref, how: 'wikidata-P159:' + id, src: 'https://www.wikidata.org/wiki/' + id, hq: x.hq };
    }
    // 公司名以省名开头（山东能源、湖南钢铁…）时，总部须在该省，否则丢弃该来源
    const provOfName = provFromText(f.zh.slice(0, 4));
    const provOk = (r) => !r || !provOfName || String(cityByCode[r.city]?.prov) === String(provOfName) || cityByCode[r.city]?.code === String(provOfName);
    if (!provOk(wdRes)) { gaps.push(`世界500强 Wikidata P159 与公司名省份不符、已丢弃：${f.zh} → ${cityByCode[wdRes.city]?.name}`); wdRes = null; }
    if (!provOk(res)) res = null;
    // (1b) zh.wikipedia 全文搜索首条结果（cities-fetch.mjs fortunesearch）：条目名与公司名至少 2 个字相同，且信息框总部可解析
    let srRes = null;
    if (!res) {
      const t = fortuneSearch[f.zh]?.[0];
      const core = f.zh.replace(/(集团|股份)?(控股)?有限(责任)?公司$|公司$/, '');
      // 须是公司条目（有公司信息框）；条目名须含公司字号前两字之一且共有 ≥ 2 字（排除「德龙钢铁→中国宝武钢铁集团」这类只共享行业词的命中），或条目正文含公司简称
      const isCompany = t && fortunePages[t] && /Infobox[ _]?company|公司信息框/i.test(fortunePages[t]);
      const brandHit = t && [...core.slice(0, 2)].some((ch) => t.includes(ch)) && [...new Set(core)].filter((ch) => t.includes(ch)).length >= 2;
      if (isCompany && (brandHit || (core.length >= 2 && fortunePages[t].includes(core)))) {
        const h = infoboxHQ(fortunePages[t]);
        const v = h ? toHans(h.value) : '';
        const pc = provFromText(v);
        const mm = v ? matchCity(v, { provs: pc ? [pc] : null, allowCountyShort: false }) || (/香港/.test(v) ? { city: cityByCode['810000'] } : null) || (/台湾|臺灣|台北|新北|新竹|桃园|桃園|台中|高雄/.test(v) ? { city: cityByCode['710000'] } : null) : null;
        if (mm?.city) srRes = { city: mm.city.code, how: 'zhwiki-search+infobox:' + h.field, src: wikiUrl(t), hq: v.slice(0, 40) };
        if (!provOk(srRes)) srRes = null;
      }
      if (srRes) res = srRes;
    }
    if (res && wdRes && res.city !== wdRes.city) gaps.push(`世界500强总部来源不一致（采用维基百科）：${f.zh} 维基百科=${cityByCode[res.city]?.name} Wikidata=${cityByCode[wdRes.city]?.name}`);
    if (!res) res = wdRes;
    // (3) 公司名以地级市名开头（如「厦门象屿」「铜陵有色」）
    if (!res) {
      const c = cityList.filter((c) => c.kind !== 'province' && (f.zh.startsWith(c.name) || (c.short.length >= 2 && f.zh.startsWith(c.short)))).sort((a, b) => b.name.length - a.name.length)[0];
      if (c) res = { city: c.code, how: 'name-prefix', src: null, hq: c.name };
    }
    // (4) 与 A 股上市公司简称一致（如「紫金矿业」「顺丰控股」）→ 注册地
    if (!res) {
      const core = f.zh.replace(/(集团|股份)?有限(责任)?公司$/, '').replace(/[()（）]/g, '');
      const x = listed.find((x) => x.city && (x.name === core || x.name === core.replace(/集团$/, '') || x.name === core.replace(/集团$/, '') + '股份'));
      if (x) res = { city: x.city, how: 'a-share:' + x.code + '.' + x.ex, src: null, hq: cityByCode[x.city]?.name };
    }
    if (!res) gaps.push(`世界500强总部未解析：${f.rank} ${f.zh}`);
    fortune.push({ rank: f.rank, name: f.zh, en: f.en, city: res?.city || null, hq: res?.hq || null, how: res?.how || null, src: res?.src || null });
  }
  log('fortune', fortune.length, 'resolved', fortune.filter((f) => f.city).length);
}

// ───────────────────────── 8. 城市别称 / 名片 ─────────────────────────
const wikiPages = {};
for (const f of fs.readdirSync(rawPath('citywiki')).filter((f) => /^(pref|extra)_/.test(f))) {
  for (const p of JSON.parse(readRaw('citywiki/' + f)).query.pages || []) if (!p.missing) wikiPages[p.title] = p.revisions?.[0]?.slots?.main?.content || '';
}
const nick = {}; // cityCode -> [{nick, cat, feature, county, src, how}]
const nickDropped = [];
// 信息框别称中含义明确的产业称号（只匹配整词）
const INFOBOX_CAT = [[/^(煤城|煤都)$/, 'energy:coal'], [/^(油城|石油城)$/, 'energy:oil'], [/^(钢城|钢都)$/, 'industry:steel'], [/^(瓷都|陶都|瓷城)$/, 'industry:ceramics'], [/^盐都$/, 'industry:salt'], [/^(车城|汽车城)$/, 'industry:auto']];
const addNick = (code, o) => {
  const a = (nick[code] = nick[code] || []);
  const same = a.find((x) => x.nick === o.nick && (x.county || null) === (o.county || null));
  if (!same) a.push(o);
  else if (same.cat === 'name' && o.cat !== 'name') { same.cat = o.cat; same.how += '+' + o.how; if (o.feature) same.feature = false; } // 信息框里本就是别称，保留为别称 // 信息框别称被人工分类升级
};
{
  // (a) 维基百科城市信息框 nickname 字段
  let n = 0;
  for (const c of cityList) {
    const title = WD[wdCode(c.code)]?.zhwiki;
    if (!title || !wikiPages[title]) continue;
    const own = new Set(countyList.filter((u) => u.cityCode === c.code).flatMap((u) => [u.name, u.short]));
    for (const k0 of infoboxNicknames(wikiPages[title])) {
      const k = toHans(k0);
      if (own.has(k) || k === c.name || k === c.short) { nickDropped.push(c.name + '「' + k + '」'); continue; } // 与本市现辖区县同名，易与地名混淆
      const cat = INFOBOX_CAT.find(([re]) => re.test(k))?.[1] || 'name';
      addNick(c.code, { nick: k, cat, src: wikiUrl(title), how: 'infobox' }); n++;
    }
  }
  log('infobox nicknames', n, 'cities', Object.keys(nick).length);
  // (b) 人工候选清单：在城市 / 县条目（或备选条目）正文中核实
  let ok = 0, bad = [];
  for (const e of NICKNAMES) {
    const c = cityByName[e.city];
    if (!c) { bad.push(e.city + '/' + e.nick + '（城市名不符）'); continue; }
    const needle = e.strict || e.nick;
    // 古称与现辖区县同名（杭州「临安」、苏州「姑苏」）易混淆，去掉；名山/景区（泰山、黄山、武陵源）不在此列
    if (!e.county && /^(name|culture)$/.test(e.cat) && countyList.some((u) => u.cityCode === c.code && (u.name === needle || u.short === needle))) { nickDropped.push(c.name + '「' + needle + '」（人工候选）'); continue; }
    const pages = [];
    if (e.county) pages.push(e.county);
    else { const t = WD[wdCode(c.code)]?.zhwiki; if (t) pages.push(t); }
    for (const a of e.alt || []) pages.push(a);
    let hit = null;
    for (const p of pages) {
      const txt = wikiPages[p] || '';
      if (!txt) continue;
      const nv = variantsOf(needle);
      const isAlt = (e.alt || []).includes(p);
      const placeOk = !isAlt || variantsOf(e.county || e.city).some((v) => txt.includes(v)) || txt.includes(c.short);
      if (nv.some((v) => txt.includes(v)) && placeOk) { hit = p; break; }
    }
    if (!hit) { bad.push(`${e.city}${e.county ? '·' + e.county : ''}「${needle}」`); continue; }
    ok++;
    const u = e.county ? countyByCityAndName[c.code + '|' + e.county] : null;
    addNick(c.code, { nick: e.strict || e.nick, cat: e.cat, feature: !!e.strict, county: e.county || null, countyCode: u?.code || null, src: wikiUrl(hit), how: 'curated+verified' });
  }
  log('curated verified', ok, 'rejected', bad.length);
  if (nickDropped.length) gaps.push(`信息框别称与本市现辖区县同名、已去掉（${nickDropped.length} 条）：` + nickDropped.join('；'));
  if (bad.length) gaps.push(`人工名片候选未在维基百科条目中核实、已丢弃（${bad.length} 条）：` + bad.join('；'));
  // (c) 英文维基「List of city nicknames in China」
  const en = JSON.parse(readRaw('wiki/en_List of city nicknames in China.json'));
  for (const t of parseTables(en.parse.text['*'])) for (const r of t.rows) {
    const c = cityList.find((x) => x.code && new RegExp('^' + (WD[wdCode(x.code)]?.enwiki || '###').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/,.*$/, '') + '$').test(r[0]));
    const zh = r.find((x) => /[\u4e00-\u9fff]/.test(x || ''));
    if (c && zh) addNick(c.code, { nick: toHans(zh), en: r[2], cat: 'slogan', src: 'https://en.wikipedia.org/wiki/List_of_city_nicknames_in_China', how: 'enwiki-list' });
  }
}

// ───────────────────────── 9. 汇总成城市记录 ─────────────────────────
const points = [];
const gnRejected = [];
const cityCols = {};
const col = (k, label, unit, desc) => (cityCols[k] = cityCols[k] || { label, unit, desc, values: {} });
const countyCols = {};
const ccol = (k, label, unit, desc) => (countyCols[k] = countyCols[k] || { label, unit, desc, values: {} });
const inc = (o, k, d = 1) => { o[k] = (o[k] || 0) + d; };
const listedBy = {}, listedManuf = {}, listedFin = {}, listedIT = {}, listedStar = {}, listedByCounty = {};
for (const x of listed) {
  if (!x.city) continue;
  inc(listedBy, x.city);
  if (x.ind === 'C') inc(listedManuf, x.city);
  if (x.ind === 'J') inc(listedFin, x.city);
  if (x.ind === 'I') inc(listedIT, x.city);
  if (x.board === '科创板') inc(listedStar, x.city);
  if (x.county) inc(listedByCounty, x.county);
}
const fortuneBy = {};
for (const f of fortune) if (f.city) (fortuneBy[f.city] = fortuneBy[f.city] || []).push(f);
const zonesBy = {};
for (const z of zones) if (z.city) (zonesBy[z.city] = zonesBy[z.city] || []).push(z);
const clustersBy = {};
for (const k of clusters) for (const cc of k.cities) (clustersBy[cc] = clustersBy[cc] || []).push(k);

for (const c of cityList) {
  const dv = dataV[c.code];
  const wd = WD[wdCode(c.code)];
  let lonlat = dv?.center || wd?.coord || dv?.centroid || null, how = dv?.center ? 'datav-center' : wd?.coord ? 'wikidata-P625' : 'datav-centroid';
  if (!lonlat) { gaps.push('无中心坐标：' + c.name); continue; }
  let hex = hexOfLonLat(lonlat[0], lonlat[1]);
  if (hex < 0 || !G.hexes[hex].land) hex = landHexOfLonLat(lonlat[0], lonlat[1]);
  // GeoNames：行政中心 30 km 内最近的 PPLC/PPLA*（否则 15 km 内最近的任意居民点）
  let g = null;
  if (c.prov !== 710000) {
    const near = gn.map((x) => ({ x, d: distKm(lonlat, [x.lon, x.lat]) })).filter((o) => o.d <= 30).sort((a, b) => a.d - b.d);
    g = near.find((o) => o.x.fcode === 'PPLC' && o.d <= 10) || near.find((o) => o.x.fcode === 'PPLA' && o.d <= 10) || near.find((o) => o.x.fcode === 'PPLA2') || (capitals.has(c.code) || c.kind === 'municipality' ? near.find((o) => /^PPL(C|A)$/.test(o.x.fcode)) : null) || near.find((o) => o.d <= 15) || null;
  }
  // GeoNames 质量闸：(a) 中文别名须含本市简称或本市所辖某区县简称；(b) 不得超过 Wikidata 全市人口的 105%
  if (g) {
    const names = [c.short, ...countyList.filter((u) => u.cityCode === c.code).map((u) => u.short)].filter((s) => s && s.length >= 2);
    const nameOk = !g.x.zh.length || g.x.zh.some((z) => names.some((s) => z.includes(s)));
    const wdp = WD[wdCode(c.code)]?.pop?.v;
    const popOk = !(wdp && g.x.pop > wdp * 1.05);
    if (!nameOk || !popOk) { gnRejected.push(`${c.name}←${g.x.name}(${g.x.pop}${!nameOk ? '，名称不符' : ''}${!popOk ? '，超过全市人口 ' + wdp : ''})`); g = null; }
  }
  const t = tier[c.code];
  const des = designation[c.code] || [];
  const props = {
    adcode: c.code, kind: c.kind, prov: String(c.prov), provName: c.provName,
    centerFrom: how, wikidata: wd?.item || null, zhwiki: wd?.zhwiki ? wikiUrl(wd.zhwiki) : null,
    isCapital: capitals.has(c.code), isMunicipality: c.kind === 'municipality',
    tier: t?.tier || null, tierName: t?.tierName || null, tierRank: t?.rank || null, charmIndex: t?.charm || null,
    gnName: g?.x.name || null, gnPop: g?.x.pop || null, gnId: g?.x.id || null,
    wdPop: wd?.pop?.v || null, wdPopYear: wd?.pop?.t || null,
    designations: des.map((d) => d.label),
    nicknames: (nick[c.code] || []).filter((n) => n.cat !== 'slogan' && !n.feature).map((n) => ({ nick: n.nick, cat: n.cat, county: n.county || undefined, src: n.src })),
    features: (nick[c.code] || []).filter((n) => n.feature).map((n) => ({ text: n.nick, cat: n.cat, county: n.county || undefined, src: n.src })),
    slogans: (nick[c.code] || []).filter((n) => n.cat === 'slogan').map((n) => ({ text: n.nick, en: n.en, src: n.src })),
    clusters: (clustersBy[c.code] || []).map((k) => ({ name: k.name, batch: k.batch, status: k.status, field: k.field })),
    etdz: (zonesBy[c.code] || []).filter((z) => z.kind === 'etdz').map((z) => z.name),
    hitech: (zonesBy[c.code] || []).filter((z) => z.kind === 'hitech').map((z) => z.name),
    ftz: (zonesBy[c.code] || []).filter((z) => z.kind === 'ftz').map((z) => z.name.replace(/^.*·/, '')),
    fortune500: (fortuneBy[c.code] || []).sort((a, b) => a.rank - b.rank).map((f) => ({ rank: f.rank, name: f.name })),
    listedA: listedBy[c.code] || 0, listedManuf: listedManuf[c.code] || 0, listedFin: listedFin[c.code] || 0, listedIT: listedIT[c.code] || 0, listedStar: listedStar[c.code] || 0,
  };
  points.push({ kind: 'city', name: c.name, lon: +lonlat[0].toFixed(4), lat: +lonlat[1].toFixed(4), hex, props });
  const v = (k, label, unit, val, desc) => { if (val != null) col(k, label, unit, desc).values[c.code] = val; };
  v('tier2025', '城市分级（2025）', '级', t?.tier ?? null, '1=一线 2=新一线 3=二线 4=三线 5=四线 6=五线；第一财经·新一线城市研究所《2025新一线城市魅力排行榜》，337 座地级及以上城市');
  v('charmIndex2025', '城市魅力指数（2025）', '指数', t?.charm ?? null, '同上；转载页仅给出前 112 名');
  v('tierRank2025', '魅力排名（2025）', '名', t?.rank ?? null, '同上；前 112 名');
  v('gnPop', '中心城市人口（GeoNames）', '人', g?.x.pop ?? null, 'GeoNames cities15000 中距行政中心最近的城市点人口；口径不一（部分为市辖区或全市），仅作参考；中文名与本市/辖区县不符或超过全市人口 105% 的已置空。城区人口请用 population.urbanCore2020');
  v('wdPop', '人口（Wikidata）', '人', wd?.pop?.v ?? null, 'Wikidata P1082 最新一条（通常为全市常住人口）');
  v('clusters', '国家先进制造业集群（参与数）', '个', (clustersBy[c.code] || []).filter((k) => k.status === '公布').length, '工信部 2022 年 45 个 + 2024 年 35 个；多城市集群每个参与城市各计 1');
  v('clusters2026', '先进制造业集群（2026 公示）', '个', (clustersBy[c.code] || []).filter((k) => k.status === '公示').length || null, '工信部 2026 年 11 月公示 16 个，未正式公布');
  v('etdz', '国家级经济技术开发区', '个', (zonesBy[c.code] || []).filter((z) => z.kind === 'etdz').length, '维基百科「国家级经济技术开发区」名单');
  v('hitech', '国家高新区', '个', (zonesBy[c.code] || []).filter((z) => z.kind === 'hitech').length, '维基百科「国家级高新技术产业开发区」名单');
  v('ftzAreas', '自贸试验区片区', '个', (zonesBy[c.code] || []).filter((z) => z.kind === 'ftz').length || null, '维基百科「中国自由贸易试验区」片区列');
  v('fortune500', '世界500强总部（2026）', '家', (fortuneBy[c.code] || []).length, '财富中文网 2026 年《财富》世界 500 强中国公司；总部城市优先取维基百科公司条目信息框（含全文搜索命中条目），其次 Wikidata P159，再次公司名前缀 / A 股注册地；公司名带省名时总部须在该省');
  v('listedA', 'A股上市公司', '家', listedBy[c.code] || 0, '沪深北三所在市 A 股，按注册地；深交所用官方城市列，沪/北用注册地址解析');
  v('listedManuf', 'A股上市公司·制造业', '家', listedManuf[c.code] || 0, '证监会行业门类 C；北交所无行业字段未计');
  v('listedFin', 'A股上市公司·金融业', '家', listedFin[c.code] || 0, '证监会行业门类 J');
  v('listedIT', 'A股上市公司·信息技术', '家', listedIT[c.code] || 0, '证监会行业门类 I（信息传输、软件和信息技术服务业）');
  v('listedStar', '科创板上市公司', '家', listedStar[c.code] || 0, '上交所科创板');
  v('capital', '省会 / 直辖市 / 特区', '', capitals.has(c.code) ? '省会' : c.kind === 'municipality' ? (c.prov >= 810000 ? '特别行政区' : '直辖市') : null, 'Wikidata 省级单位 P36（首府）');
  v('designations', '国家级城市身份', '', des.length ? des.map((d) => d.label).join('、') : null, '国家中心城市 / 副省级市 / 计划单列市 / 国家级新区（维基百科）');
  const nk = (nick[c.code] || []).filter((n) => n.cat !== 'slogan' && !n.feature);
  v('nicknames', '别称 / 城市名片', '', nk.length ? [...new Set(nk.map((n) => (n.county ? n.county + '·' : '') + n.nick))].join('、') : null, '维基百科城市信息框 nickname 字段（去掉与本市现辖区县同名者）+ 人工候选经维基百科条目核实；不含口号与产业特色');
  const ft = (nick[c.code] || []).filter((n) => n.feature);
  v('features', '产业特色（核实）', '', ft.length ? ft.map((n) => (n.county ? n.county + '·' : '') + n.nick).join('、') : null, '人工候选的产业/文化特色词，在维基百科城市条目正文中核实出现');
}
for (const [k, n] of Object.entries(listedByCounty)) ccol('listedA', 'A股上市公司', '家', '按注册地址解析到区县（深交所城市列 + 地址中的区县名）；只覆盖约三分之二的公司，注册在高新区/经开区等功能区的多数未计入（见城市列 listedA）').values[k] = n;

// hex 列：城市中心格 + 上市公司按区县落到县治所在格
const N = G.hexes.length;
const hexOwners = {};
const hexTier = new Array(N).fill(null), hexListed = new Array(N).fill(null), hexZones = new Array(N).fill(null), hexClusters = new Array(N).fill(null);
for (const p of points) {
  if (p.hex < 0) continue; // 南海三沙等离网点（SCHEMA offGrid）
  const tv = p.props.tier ? 7 - p.props.tier : 0.5;
  (hexOwners[p.hex] = hexOwners[p.hex] || []).push(p.name);
  hexTier[p.hex] = Math.max(hexTier[p.hex] ?? -1, tv); // 两市行政中心同格时取较高分级
  hexZones[p.hex] = (hexZones[p.hex] || 0) + p.props.etdz.length + p.props.hitech.length;
  hexClusters[p.hex] = (hexClusters[p.hex] || 0) + p.props.clusters.filter((k) => k.status === '公布').length;
}
const hexShared = Object.entries(hexOwners).filter(([, a]) => a.length > 1).map(([h, a]) => h + ':' + a.join('+'));
if (hexShared.length) gaps.push('两个地级单位行政中心落在同一格（hex 值：分级取高者，园区/集群/上市公司相加）：' + hexShared.join('；'));
let listedAtCentre = 0;
for (const x of listed) {
  if (!x.city) continue;
  const u = x.county ? C.byAdcode[x.county] : null;
  let h = -1;
  if (u) h = hexOfLonLat(u.lon, u.lat);
  if (h < 0) { const p = points.find((p) => p.props.adcode === x.city); h = p ? p.hex : -1; listedAtCentre++; }
  if (h >= 0) hexListed[h] = (hexListed[h] || 0) + 1;
}

const nListedCity = listed.filter((x) => x.city).length, nListedCounty = listed.filter((x) => x.county).length;
gaps.push(`A 股区县落点：${nListedCity} 家已定位到地级单位，其中 ${nListedCounty} 家（${(100 * nListedCounty / nListedCity).toFixed(0)}%）解析到区县；其余 ${listedAtCentre} 家（多为注册在高新区/经开区等功能区、地址不含区县名）放在城市行政中心格。县级 listedA 列只含解析到区县的公司`);
if (gnRejected.length) gaps.push(`GeoNames 中心城市人口未通过质量闸、置空（${gnRejected.length} 个）：` + gnRejected.join('；'));
const layer = {
  id: 'cities', title: '城市与产业特色', year: '2025–2026',
  sources: [
    { name: 'DataV.GeoAtlas 行政区划边界（center 行政中心坐标）', publisher: '阿里云 DataV', url: 'https://geo.datav.aliyun.com/areas_v3/bound/', license: '公开下载（遵从国家地理信息公共服务平台审图号数据）', retrieved: '已缓存于 raw/boundaries' },
    { name: 'Wikidata 地级行政区（P442 区划码、P625 坐标、P1082 人口）', publisher: 'Wikidata', url: 'https://query.wikidata.org/', license: 'CC0', retrieved: TODAY },
    { name: 'GeoNames cities15000', publisher: 'GeoNames', url: 'https://download.geonames.org/export/dump/cities15000.zip', license: 'CC BY 4.0', retrieved: TODAY },
    { name: '2025新一线城市魅力排行榜（337 城分级完整名单，买购网转载）', publisher: '第一财经·新一线城市研究所', url: 'https://www.maigoo.com/news/733623.html', license: '新闻转载，仅引用分级结果', retrieved: TODAY },
    { name: '工信部公布45个国家先进制造业集群名单（2022，澎湃新闻转载）', publisher: '工业和信息化部', url: 'https://m.thepaper.cn/baijiahao_20988380', license: '政府公开信息', retrieved: TODAY },
    { name: '工业和信息化部关于公布2024年国家先进制造业集群名单的通知（附件 PDF）', publisher: '工业和信息化部 / 中国政府网', url: 'https://www.gov.cn/zhengce/zhengceku/202412/P020241216828680409717.pdf', license: '政府公开信息', retrieved: TODAY },
    { name: '2026 年国家先进制造业集群公示（16 个，凤凰网转述）', publisher: '凤凰网「城市24小时」', url: 'https://news.ifeng.com/c/8xok7SSsZ0O', license: '新闻', retrieved: TODAY },
    { name: '深圳4个先进制造业集群入选「国家队」（集群正式名称核对）', publisher: '深圳市人民政府', url: 'http://www.sz.gov.cn/cn/xxgk/zfxxgj/zwdt/content/post_10288685.html', license: '政府公开信息', retrieved: TODAY },
    { name: '维基百科：国家级经济技术开发区 / 国家级高新技术产业开发区 / 中国自由贸易试验区 / 国家中心城市 / 副省级市 / 计划单列市 / 国家级新区', publisher: 'Wikipedia', url: 'https://zh.wikipedia.org/', license: 'CC BY-SA 4.0', retrieved: TODAY },
    { name: '2026年《财富》世界500强排行榜', publisher: '财富中文网', url: 'https://www.fortunechina.com/fortune500/c/2026-07/28/content_475298.htm', license: '引用排名与公司名', retrieved: TODAY },
    { name: '深交所 A 股列表（含省份、城市）', publisher: '深圳证券交易所', url: 'https://www.szse.cn/market/product/stock/list/index.html', license: '交易所公开信息', retrieved: TODAY },
    { name: '上交所股票列表（主板 + 科创板）', publisher: '上海证券交易所', url: 'https://www.sse.com.cn/assortment/stock/list/share/', license: '交易所公开信息', retrieved: TODAY },
    { name: '东方财富 F10 公司概况（注册地址）+ 北交所行情列表', publisher: '东方财富', url: 'https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=RPT_F10_BASIC_ORGINFO', license: '公开网页数据，仅用于定位注册地', retrieved: TODAY },
    { name: '维基百科城市条目信息框 nickname + 条目正文（名片核实）', publisher: 'Wikipedia', url: 'https://zh.wikipedia.org/', license: 'CC BY-SA 4.0', retrieved: TODAY },
    { name: 'List of city nicknames in China', publisher: 'English Wikipedia', url: 'https://en.wikipedia.org/wiki/List_of_city_nicknames_in_China', license: 'CC BY-SA 4.0', retrieved: TODAY },
  ],
  hex: {
    cityTier: { label: '城市中心（分级）', unit: '级', desc: '城市行政中心所在格：6=一线 … 1=五线，0.5=未分级（港澳台、省直辖县等）；两市同格时取较高者（太原/晋中、珠海/澳门）', values: hexTier },
    listedA: { label: 'A股上市公司', unit: '家', desc: '按注册地区县落到县治所在格；地址解析不到区县的（约三分之一，多在高新区/经开区）放在城市行政中心格', values: hexListed },
    devZones: { label: '国家级经开区+高新区', unit: '个', desc: '落在城市中心格', values: hexZones },
    clusters: { label: '国家先进制造业集群', unit: '个', desc: '落在城市中心格（2022+2024 正式名单）', values: hexClusters },
  },
  county: countyCols,
  city: cityCols,
  points,
  lists: {
    clusters: clusters.map((k) => ({ name: k.name, batch: k.batch, status: k.status, field: k.field, cities: k.cities, note: k.note, src: k.src })),
    zones: zones.map((z) => ({ kind: z.kind, name: z.name, year: z.year, city: z.city, county: z.county, src: z.src })),
    fortune500: fortune,
  },
  civ: {},
};
fs.writeFileSync(rawPath('build_gaps.json'), JSON.stringify(gaps, null, 1));
fs.writeFileSync(rawPath('listed_located.json'), JSON.stringify(listed));
const file = writeLayer('cities', layer);
log('wrote', file, (fs.statSync(file).size / 1e6).toFixed(2), 'MB; gaps', gaps.length);

// 城区推导（读取已存在的其他图层）
await import('./cities-districts.mjs');
