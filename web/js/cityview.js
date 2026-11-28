import { noFaith } from './prefs.js';
import { renderRadarSvg } from './radar.js';
// 城市视图（对应原作的 City View）：点城市 → 镜头飞到该市领土、其余地图变暗、领土描金边，
// 每格一个小标签（格内人口 · 主要土地覆盖），城区徽章画在市中心周围的格上（位置为示意），
// 市中心的城市横幅放大；右侧（手机为底部抽屉）是一条长滚动的城市面板：市民 / 城区 / 经济 / 就业 / 资源 / 对比。
// 数据：civ 图层（cities / wonders / resources / hex.owner / hex.cityHex）+ cityview 图层
//       （pipeline/86-cityview.mjs：七普行业 / 职业 / 教育 / 民族、人口结构、经济要点，全部取自已有图层字段）。
//
// 本模块给 app 增加：
//   app.openCity(adcode, { fly = true } = {}) → Promise   打开城市视图（未知 adcode 时忽略）
//   app.closeCity({ restore = true } = {})                 关闭；restore 时镜头飞回打开前的位置
//   app.cityView                                           { open: adcode|null }（只读快照）
//   app.currentView()                                      城市视图打开时 → { view: 'city', city }；否则交给原有实现 / null
//   app.onCityChange                                       [(adcode|null) => void] 打开 / 切换 / 关闭时调用
//   app.openCityList()                                     城市列表（模态框）
// 本模块会读取（可选，若其他模块提供）：
//   app.openProvince(adcode)  省份标签点击；没有时退回 app.focusPlace({kind:'province'})
//   app.provColor(adcode) / app.tiles.provColor(adcode)  省份「玩家颜色」（领土描边 / 横幅左侧色块）；没有时用金色
//   app.banners.boxes()       旗标模块本帧画出的旗标框：放大横幅盖在本市旗标上；没有时画在市中心上方
// 本模块设置 app.state.cityView = 打开的 adcode（旗标模块据此把其它旗标淡到 35%），关闭时为 null。
//   app.openHelp('methods')   页脚「方法说明」
let app, store, civ, CV = null, cvLoading = null;
let byAd = new Map();        // adcode → civ city
let wonderById = new Map();
let territory = new Map();   // adcode → [hex]（按 civ.hex.owner）
let myHighlight = null;      // 本模块设置的高亮集合（只清除自己的）
let listState = { sort: 'gdp', dir: -1, tier: 'all', q: '' };
let cur = null;              // 当前打开的城市视图状态
let prevCam = null;          // 打开前的镜头 {ox, oy, k}
let anim = 0;                // 镜头动画 rAF
let dock = null;             // 右侧面板
let natCache = null;

const SQ3 = Math.sqrt(3);
const CX = [0, 1, 2, 3, 4, 5].map((k) => Math.cos(Math.PI / 180 * (60 * k - 30)));
const CY = [0, 1, 2, 3, 4, 5].map((k) => Math.sin(Math.PI / 180 * (60 * k - 30)));
const DIR_EDGE = [[0, 1], [5, 0], [4, 5], [3, 4], [2, 3], [1, 2]]; // 与 map.js 相同：方向 d 的共享边角点

const YIELDS = [
  ['food', '食物', '🌾', '#7fbf3f'], ['production', '生产力', '⚙️', '#d9823b'], ['gold', '金币', '💰', '#f2c94c'],
  ['science', '科技', '🔬', '#4fa3e0'], ['culture', '文化', '🎭', '#b07ce0'], ['faith', '信仰', '🛐', '#e8d9a8'],
];
const DISTRICT = {
  government: ['🏛️', '#b8503a', '政府广场'], campus: ['🎓', '#4a7bd0', '学院'], industrial: ['🏭', '#c2643a', '工业区'],
  commercial: ['💰', '#d0a23a', '商业中心'], harbor: ['⚓', '#2f8fb0', '港口'], theater: ['🎭', '#a15bc4', '剧院广场'],
  holySite: ['🛕', '#9d8fd0', '圣地'], aerodrome: ['✈️', '#7d8ea3', '航空港'], dam: ['💧', '#3f8fd0', '水坝'],
  entertainment: ['🎡', '#d0508a', '娱乐区'], neighborhood: ['🏘️', '#a8754c', '社区'],
};
// 城区 → 七普行业（区位商证据）与 A 股行业（上市公司构成证据）
const D_IND = {
  campus: { keys: ['indI', 'indM'], label: '信息技术 + 科研技术服务（行业 I + M）', listed: [['cities.listedIT', '信息技术'], ['cities.listedStar', '科创板']] },
  commercial: { keys: ['indJ'], label: '金融业（行业 J）', listed: [['cities.listedFin', '金融业']] },
  industrial: { keys: ['indB', 'indC'], label: '采矿 + 制造业（行业 B + C）', listed: [['cities.listedManuf', '制造业']] },
  harbor: { keys: ['ind_water'], label: '水上运输业' },
  theater: { keys: ['indR'], label: '文化体育和娱乐业（行业 R）' },
  entertainment: { keys: ['indH'], label: '住宿和餐饮业（行业 H）' },
  aerodrome: { keys: ['ind_air'], label: '航空运输业' },
  government: { keys: ['indS'], label: '公共管理和社会组织（行业 S）' },
  dam: { keys: ['indD'], label: '电力热力燃气及水（行业 D）' },
};
// 劳动力图示：10 组职业（七普职业大类 / 中类重组）
const WORK = [
  ['mgr', '负责人', '#3d4f86', (o) => o.occ_mgr, '单位负责人'],
  ['sci', '科研 · 工程 · IT', '#2f8fc4', (o) => sum(o.occ_scientist, o.occ_engineerPro, o.occ_itService), '科学研究、工程技术、信息技术服务人员'],
  ['teach', '教师', '#8a5bc4', (o) => o.occ_teacher, '教学人员'],
  ['health', '医护', '#d8dde4', (o) => o.occ_health, '卫生专业技术人员'],
  ['pro', '其他专业技术', '#6f8fa8', (o) => diff(o.occ_pro, o.occ_scientist, o.occ_engineerPro, o.occ_teacher, o.occ_health), '经济金融、法律、文艺、新闻、农业技术等专业人员'],
  ['clerk', '办事人员', '#c9a23a', (o) => o.occ_clerk, '办事人员和有关人员'],
  ['service', '服务人员', '#d07a3a', (o) => diff(o.occ_service, o.occ_itService), '批发零售、住宿餐饮、交通运输等服务人员'],
  ['farm', '农林牧渔', '#6c9a3a', (o) => o.occ_farm, '农、林、牧、渔业生产及辅助人员'],
  ['build', '建筑施工', '#e0b020', (o) => o.occ_construction, '建筑施工人员'],
  ['make', '生产制造', '#8a5a3a', (o) => diff(o.occ_prod, o.occ_construction), '生产制造及有关人员（不含建筑施工）'],
];
const AGES = [
  ['kid', '0–14 岁', '#9fd76a', (x) => x['population.share0_14']],
  ['work', '15–59 岁', '#4fa3e0', (x) => x['population.share15_59']],
  ['s60', '60–64 岁', '#c9a45c', (x) => dnum(x['population.share60p'], x['population.share65p'])],
  ['s65', '65–79 岁', '#d9823b', (x) => dnum(x['population.share65p'], x['population.share80p'])],
  ['s80', '80 岁及以上', '#b0675a', (x) => x['population.share80p']],
];
const EDU = [
  ['col', '大学（大专及以上）', '#4fa3e0', (e) => e.collegePer100k],
  ['sen', '高中（含中专）', '#7fbf3f', (e) => e.seniorPer100k],
  ['jun', '初中', '#c9a45c', (e) => e.juniorPer100k],
  ['pri', '小学', '#d9823b', (e) => e.primaryPer100k],
  ['oth', '其他（未上学 / 学龄前）', '#6b6f78', (e) => (e.collegePer100k != null ? 100000 - sum(e.collegePer100k, e.seniorPer100k, e.juniorPer100k, e.primaryPer100k) : null)],
];
const LC = { Tree: ['🌲', '林地'], Shrub: ['🌿', '灌丛'], Grass: ['🌱', '草地'], Crop: ['🌾', '耕地'], Built: ['🏙️', '建成区'], Bare: ['🏜️', '裸地'], Snow: ['❄️', '冰雪'], Water: ['💧', '水体'], Wetland: ['🪷', '湿地'] };
const WONDER_KIND = { heritage: '世界文化遗产', natural: '世界自然遗产', park: '景区 / 博物馆', university: '高校', science: '大科学装置', religious: '宗教建筑', engineering: '工程' };
const RES_CLASS = { strategic: ['战略', '#e0604c'], luxury: ['奢侈', '#b07cd8'], bonus: ['加成', '#7ec46a'] };
const TIERS = ['一线城市', '新一线城市', '二线城市', '三线城市', '四线城市', '五线城市'];
const TABS = [['citizens', '市民', '👥'], ['districts', '城区', '⬡'], ['economy', '经济', '💰'], ['workforce', '就业', '🏭'], ['resources', '资源', '⛏️'], ['compare', '对比', '⚖️']];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isN = (v) => typeof v === 'number' && isFinite(v);
function sum(...a) { if (a.some((v) => !isN(v))) return null; return a.reduce((s, v) => s + v, 0); }
function diff(a, ...b) { if (!isN(a)) return null; return Math.max(0, a - b.reduce((s, v) => s + (isN(v) ? v : 0), 0)); }
function dnum(a, b) { return isN(a) && isN(b) ? Math.max(0, a - b) : null; }
const num = (x, d = 0) => (x == null || !isFinite(x) ? '—' : x.toLocaleString('zh-CN', { maximumFractionDigits: d }));
function fmtPop(v) { if (v == null) return '—'; return v >= 1e8 ? num(v / 1e8, 2) + ' 亿人' : v >= 1e4 ? num(v / 1e4, v >= 1e6 ? 0 : 1) + ' 万人' : num(v) + ' 人'; }
function shortPop(v) { if (!isN(v)) return '—'; return v >= 1e8 ? (v / 1e8).toFixed(2) + '亿' : v >= 1e6 ? Math.round(v / 1e4) + '万' : v >= 1e4 ? (v / 1e4).toFixed(1) + '万' : String(Math.round(v)); }
function fmtGdp(v) { if (v == null) return '—'; return v >= 1e4 ? num(v / 1e4, 2) + ' 万亿元' : num(v, 0) + ' 亿元'; }
function fmtY(v) { if (v == null) return '—'; return v >= 10 ? num(v, 0) : num(v, 2); }
const pc = (v, d = 1) => (isN(v) ? (v * 100).toFixed(d) + '%' : '—');
const isNoStats = (c) => [710000, 810000, 820000].includes(c.adcode) || c.prov === 710000;
const hasHex = (c) => Number.isInteger(c?.hex) && c.hex >= 0; // 三沙等 hex 为 null（null >= 0 在 JS 里为 true）
const isPhone = () => window.innerWidth <= 720;
function gdpMethod(m) {
  if (!m) return { label: '', warn: false };
  if (m === 'official-province') return { label: '官方统计（直辖市即省级值）', warn: false };
  if (m === 'reported') return { label: '公报 / 年鉴实报值', warn: false };
  if (m === 'reported-wikiarticle') return { label: '实报值（取自维基百科条目信息框，可信度较低）', warn: false, low: true };
  if (m === 'reported-wikitext') return { label: '实报值（取自维基百科条目正文，可信度较低）', warn: false, low: true };
  // 2025：主来源为统计公报汇编站（聚汇数据），新疆地州与兵团口径重叠，全区等比缩放（-provscaled）
  const ps = /-provscaled$/.test(m); if (ps) { const b = gdpMethod(m.replace(/-provscaled$/, '')); return { ...b, label: b.label + '；新疆地州与兵团口径重叠，已按全区等比缩放', warn: true }; }
  if (m === 'reported-compiled') return { label: '实报值（转引自统计公报汇编站「聚汇数据」）', warn: false, low: true };
  let k = /^scaled-from-(\d{4})$/.exec(m); if (k) return { label: `推算：由 ${k[1]} 年实报值按本省名义增速折算`, warn: true };
  k = /^share-from-(\d{4})$/.exec(m); if (k) return { label: `推算：按 ${k[1]} 年占全省份额 × 本省当年 GDP`, warn: true };
  if (m === 'chen-share') return { label: '推算：按夜光 GDP 栅格（Chen 2022）占全省份额', warn: true };
  return { label: m, warn: true };
}
const methodZh = (t) => String(t || '').replace(/（((?:scaled|share)-from-\d{4}(?:-provscaled)?|chen-share|reported-compiled(?:-provscaled)?)）/g, (_, m) => '（' + gdpMethod(m).label.replace(/^推算：/, '') + '）').replace(/，见 sources\/economy\.md/, '（方法见「说明 → 方法说明 → 经济」）');
// 管线备注 → 面向读者的句子（原文放在 title 里）
function noteZh(t) {
  const s = String(t || '');
  if (/gdp202\d 为 0/.test(s)) return '该市没有公开的 GDP 数据，金币产出不计（不是零）。';
  if (/hex 为 null/.test(s)) return '市中心不在 25 km 网格内，产出只计落在网格上的县域部分。';
  if (/^港澳/.test(s)) return '香港、澳门暂无可比统计数据，产出不计（人口取 2021 年港澳人口普查）。';
  if (/^台湾省/.test(s)) return '台湾省暂无可比统计数据，产出与统计值不计。';
  return methodZh(s).replace(/economy\.city\.gdp202\d|population\.[\w.]+/g, '').replace(/[（(]\s*[)）]/g, '');
}
const SRC_ZH = { 'hb-appendix': '《湖北统计年鉴2025》附录（转载国家统计局分省数据）', hb: '《湖北统计年鉴2025》', gd: '《广东统计年鉴2025》', sd: '《山东统计年鉴2025》', yn: '《云南统计年鉴2025》', wikiArticle: '维基百科城市条目信息框', wikiText: '维基百科城市条目正文', chen: 'Chen 2022 夜光 GDP 栅格' };
function srcZh(src) {
  const m = /（([^）]*)）\s*$/.exec(src || ''); if (!m) return esc(src || '');
  const k = m[1]; const t = SRC_ZH[k] || (k.startsWith('wiki:') ? `维基百科「${k.slice(5)}」` : k.replace(/，?低置信度/, ''));
  return `<span title="${esc(src)}">${esc(t)}</span>`;
}
// 推算的 GDP：保留 3 位有效数字并加「估」（推算口径放在 title）
const gdpIsEst = (g) => !!(g?.method && !/^reported|official/.test(g.method));
function gdpCell(g) { if (!gdpIsEst(g)) return num(g.value, 0); return `≈${num(+g.value.toPrecision(3), 0)}<i class="cv-est" title="${esc(gdpMethod(g.method).label)}">估</i>`; }
const KIND_ZH = { telescope: '望远镜', light_source: '光源', accelerator: '加速器', neutrino: '中微子实验', cosmic_ray: '宇宙线观测站', underground_lab: '地下实验室' };
const METRIC_ZH = { 'Nature Index Share 2025': '自然指数贡献份额（Share）2025', 'Wikidata sitelinks': 'Wikidata 语言版本数' };
function kindName(c) {
  if (c.adcode >= 810000 && c.adcode < 830000) return '特别行政区';
  if (c.kind === 'municipality') return '直辖市';
  if (c.kind === 'province') return '省级单位';
  if (c.kind === 'direct-county') return '省直辖县级单位';
  if (/自治州$/.test(c.name)) return '自治州';
  if (/盟$/.test(c.name)) return '盟';
  if (/地区$/.test(c.name)) return '地区';
  return '地级市';
}
const shortName = (n) => (n.length > 3 ? n.replace(/(特别行政区|自治州|地区|市|盟)$/, '') : n.replace(/市$/, '')) || n;
const provColor = (ad) => { try { return app.provColor?.(ad) || app.tiles?.provColor?.(ad) || '#c9a45c'; } catch { return '#c9a45c'; } };

export async function install(a) {
  app = a; store = a.store;
  if (!store.has('civ')) { console.warn('cityview: civ 图层不存在'); return; }
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'css/cityview.css'; document.head.appendChild(link);
  civ = await store.layer('civ');
  byAd = new Map(civ.cities.map((c) => [c.adcode, c]));
  wonderById = new Map((civ.wonders || []).map((w) => [w.id, w]));
  const own = civ.hex.owner || [];
  for (let i = 0; i < own.length; i++) { const o = own[i]; if (o == null) continue; let l = territory.get(o); if (!l) territory.set(o, (l = [])); l.push(i); }

  buildDock();
  app.openCity = openCity; app.closeCity = closeCity; app.openCityList = openList;
  app.onCityChange = app.onCityChange || [];
  Object.defineProperty(app, 'cityView', { configurable: true, get: () => ({ open: cur ? cur.ad : null }) });
  const prevView = app.currentView;
  app.currentView = () => (cur ? { view: 'city', city: cur.ad } : (typeof prevView === 'function' ? prevView() : null));

  // 地图叠加：每帧画（镜头动画中也要跟着动），只画本市领土附近的少量元素
  app.map.staticOverlays.push({ draw: (ctx, map) => { if (cur) drawCity(ctx, map); } });

  // 点击：城市中心格 → 城市视图；城市视图打开时，领土内的点击留在视图内，领土外关闭视图并交给后面的处理（省视图等）
  app.onHexClick.push((i) => {
    if (myHighlight && !cur && app.map.highlight === myHighlight && !myHighlight.has(i)) clearHighlight();
    const ad = civ.hex.cityHex?.[i];
    if (cur) {
      if (ad != null && byAd.has(ad) && ad !== cur.ad) { openCity(ad); return true; }
      if (cur.set.has(i) || i === cur.centre) { app.map.selected = -1; app.map.requestFrame(); return true; }
      closeCity({ restore: false });
      return false;
    }
    if (ad != null && byAd.has(ad)) { openCity(ad); return true; }
    return false;
  });
  // 格子面板里附城市卡片
  app.panelSections.push((i) => {
    const ad = civ.hex.owner?.[i] ?? store.countyOfHex(i)?.city;
    const c = byAd.get(ad); if (!c) return '';
    if (c.prov === 710000) return '';
    return cardHtml(c, civ.hex.cityHex?.[i] === ad);
  });
  // 搜索选中城市：直接进入城市视图（调用方传 noCityView 时只飞过去）
  const orig = app.focusPlace;
  app.focusPlace = (h) => { if (h?.kind === 'city' && !h.noCityView && byAd.has(h.ad)) { openCity(h.ad); return; } return orig(h); };

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-cv-open],[data-cv-fly],[data-cv-clear]'); if (!t) return;
    if (t.dataset.cvOpen) { e.preventDefault(); if (t.closest('#modal')) app.closeModal(); openCity(+t.dataset.cvOpen); }
    else if (t.dataset.cvFly) { e.preventDefault(); flyTo(+t.dataset.cvFly); }
    else if (t.dataset.cvClear != null) { e.preventDefault(); clearHighlight(); }
  });
  document.querySelector('#panel-close')?.addEventListener('click', clearHighlight);
  // 城区徽章点击（按上次绘制的屏幕位置命中）
  const cv = app.map.cv; let down = null;
  cv.addEventListener('pointerdown', (e) => { down = [e.offsetX, e.offsetY]; });
  cv.addEventListener('click', (e) => {
    if (!cur || !down || Math.abs(e.offsetX - down[0]) + Math.abs(e.offsetY - down[1]) > 5) return;
    const hit = (cur.hits || []).find((h) => e.offsetX >= h.x0 && e.offsetX <= h.x1 && e.offsetY >= h.y0 && e.offsetY <= h.y1);
    if (hit) scrollToDistrict(hit.k);
  });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', () => { if (cur) layoutDock(); });
  // 后退到不含城市视图的地址：关闭（urlstate 只关模态框里的旧城市视图）
  const onNav = () => { if (cur && !/(^|[#&])view=city(&|$)/.test(location.hash)) closeCity({ restore: false }); };
  window.addEventListener('popstate', onNav); window.addEventListener('hashchange', onNav);

  app.topButtons('🏙️ 城市', '全部地级城市列表（可按人口、GDP、产出排序）', openList);
  // 空闲时预载城市视图数据（约 1 MB）
  // cityview.json（约 1 MB）不再预载：第一次打开城市视图时才下载
}

function loadCV() {
  if (CV) return Promise.resolve(CV);
  if (!store.has('cityview')) return Promise.resolve(null);
  if (!cvLoading) cvLoading = store.layer('cityview').then((L) => { CV = L?.cv || null; return CV; }).catch((e) => { cvLoading = null; throw e; });
  return cvLoading;
}

function clearHighlight() { if (app.map && app.map.highlight === myHighlight) { app.map.highlight = null; app.map.redraw(); } myHighlight = null; }
function hexesOf(ad) { const t = territory.get(ad); if (t?.length) return t; const c = byAd.get(ad); return hasHex(c) ? [c.hex] : []; }
function flyTo(ad) {
  const list = hexesOf(ad); if (!list.length) return;
  app.closeModal();
  const map = app.map;
  map.flyToHexes(list);
  myHighlight = new Set(list); map.highlight = myHighlight;
  const c = byAd.get(ad);
  map.selected = hasHex(c) ? c.hex : list[0];
  map.redraw();
  if (hasHex(c) && store.countyOfHex(c.hex)) app.showHexPanel(c.hex);
}

// ================= 打开 / 关闭 =================
async function openCity(ad, { fly = true } = {}) {
  ad = +ad; const c = byAd.get(ad); if (!c) return;
  app.announce?.(`已打开城市：${c.name}，${c.provName || ''}`);
  const map = app.map;
  if (!cur && !prevCam) prevCam = { ox: map.ox, oy: map.oy, k: map.k };
  try { await loadCV(); } catch (e) { console.warn('cityview: cityview 图层载入失败', e); }
  // 领土只算陆地格：以水面为主的格（近海、湖面）不铺色、不放小标签和城区徽章
  const all = territory.get(ad) || [];
  const land = all.filter((i) => !app.tiles?.isWater?.(i));
  const list = land.length ? land : all;
  const set = new Set(list);
  const centre = hasHex(c) ? c.hex : -1;
  app.state.cityView = ad;
  cur = { ad, c, x: CV?.cities?.[ad] || null, set, list, centre, t0: performance.now(), hits: [] };
  cur.edges = buildEdges(map, set); // 没有自己格的单位（澳门）不描边，免得把邻市的格画成它的领土
  cur.plaques = placePlaques(c, list, centre);
  cur.banner = null;
  // 地图：其余部分在每帧叠加层里压暗（盖住其他城市的横幅、图标），不改底图缓存；选中框不要
  clearHighlight();
  map.selected = -1; map.hover = -1;
  app.closePanel?.();
  document.querySelector('#tooltip')?.classList.add('hidden');
  renderDock(c);
  layoutDock();
  setChip(c, list.length);
  map.redraw();
  if (fly) flyCity(c, list, centre);
  pulse(3400);
  for (const f of app.onCityChange) { try { f(ad); } catch (e) { console.warn(e); } }
}
// 地图左上角信息条：名称 · 陆地格数 · 城区位置为示意
function setChip(c, n) {
  const st = document.getElementById('stage'); if (!st) return;
  let el = document.getElementById('cv-chip');
  if (!el) { el = document.createElement('div'); el.id = 'cv-chip'; st.appendChild(el); }
  el.innerHTML = `<b>${esc(c.name)}</b> · ${n ? n + ' 格' : '不足一格'} <span class="i" title="城区徽章按证据强度放在市中心附近的领土格上，位置为示意，不代表真实园区位置；水面为主的格不计入领土">ⓘ 城区位置为示意</span>`;
}
function closeCity({ restore = true } = {}) {
  if (!cur) return;
  cur = null; app.state.cityView = null;
  dock.classList.add('hidden'); document.body.classList.remove('cv-open');
  document.getElementById('cv-chip')?.remove();
  clearHighlight();
  const map = app.map;
  if (restore && prevCam) animateCam(prevCam.ox, prevCam.oy, prevCam.k, 700); else { cancelAnimationFrame(anim); anim = 0; }
  prevCam = null;
  map.redraw();
  for (const f of app.onCityChange) { try { f(null); } catch (e) { console.warn(e); } }
}
function onKey(e) {
  if (!cur || e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
  const vis = (s) => { const el = document.querySelector(s); return el && !el.classList.contains('hidden'); };
  // 更上层的东西（模态框、搜索、帮助、弹层、输入框）先关：交给 main / 其他模块
  if (vis('#modal') || vis('#search-results') || document.querySelector('#help-splash, .us-pop:not(.hidden), #lens-pop:not(:empty), #more-lenses')) return;
  const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  closeCity();
}

// ================= 镜头 =================
function dockSize() {
  const W = window.innerWidth;
  if (isPhone()) return { w: 0, h: Math.round(window.innerHeight * 0.55) };
  return { w: W >= 1500 ? 470 : W >= 1100 ? 430 : Math.max(340, Math.round(W * 0.42)), h: 0 };
}
function viewRect(map) {
  const d = dockSize();
  if (isPhone()) return { x0: 16, y0: 16, x1: map.W - 16, y1: Math.max(120, map.H - (dock?.offsetHeight || d.h) - 12) };
  return { x0: 60, y0: 50, x1: Math.max(200, map.W - d.w - 40), y1: map.H - 70 };
}
function flyCity(c, list, centre) {
  const map = app.map, s = map.s;
  let hs = list.length ? list : centre >= 0 ? [centre] : [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of hs) { x0 = Math.min(x0, map.cx[i] - s); x1 = Math.max(x1, map.cx[i] + s); y0 = Math.min(y0, map.cy[i] - s); y1 = Math.max(y1, map.cy[i] + s); }
  if (!hs.length) { // 澳门：在网格上没有自己的格，只飞到中心点
    if (!isFinite(c.lon)) return;
    const [sx, sy] = map.lonlat2s(c.lon, c.lat); const [wx, wy] = map.s2w(sx, sy);
    x0 = wx - 3 * s; x1 = wx + 3 * s; y0 = wy - 3 * s; y1 = wy + 3 * s;
  }
  const r = viewRect(map);
  const bh = (y1 - y0) * 1.18; // 横幅在格上方，留出空间
  let k = Math.min((r.x1 - r.x0) / (x1 - x0), (r.y1 - r.y0) / bh);
  k = Math.min(k, 80 / s); // 格半径最多 80 px
  const cxw = (x0 + x1) / 2, cyw = (y0 + y1) / 2 - (bh - (y1 - y0)) / 2;
  const ox = cxw - (r.x0 + r.x1) / 2 / k, oy = cyw - (r.y0 + r.y1) / 2 / k;
  animateCam(ox, oy, k, 850);
}
function animateCam(ox1, oy1, k1, ms) {
  const map = app.map; map._touched = true;
  cancelAnimationFrame(anim);
  const ox0 = map.ox, oy0 = map.oy, k0 = map.k;
  // 以屏幕中心的世界坐标插值，比例取对数插值；远距离时中途拉远一点（「飞行」弧线）
  const W = map.W, H = map.H;
  const c0 = [ox0 + W / 2 / k0, oy0 + H / 2 / k0], c1 = [ox1 + W / 2 / k1, oy1 + H / 2 / k1];
  const dist = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) * Math.min(k0, k1);
  const arc = dist > W * 1.2 ? Math.log(dist / W) * 0.8 : 0;
  const t0 = performance.now();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / ms), e = ease(t);
    const lk = Math.log(k0) + (Math.log(k1) - Math.log(k0)) * e - arc * Math.sin(Math.PI * e);
    const k = Math.exp(lk), cx = c0[0] + (c1[0] - c0[0]) * e, cy = c0[1] + (c1[1] - c0[1]) * e;
    map.k = k; map.ox = cx - W / 2 / k; map.oy = cy - H / 2 / k;
    if (t < 1) { map.requestFrame(); anim = requestAnimationFrame(step); } else { anim = 0; map.redraw(); }
  };
  anim = requestAnimationFrame(step);
}
let pulseUntil = 0, pulseRaf = 0;
function pulse(ms) {
  pulseUntil = Math.max(pulseUntil, performance.now() + ms);
  if (pulseRaf) return;
  const tick = () => { if (!cur || performance.now() > pulseUntil) { pulseRaf = 0; app.map.requestFrame(); return; } app.map.requestFrame(); pulseRaf = requestAnimationFrame(tick); };
  pulseRaf = requestAnimationFrame(tick);
}

// ================= 地图上的城市视图 =================
function buildEdges(map, set) {
  const s = map.s, edge = new Path2D(), fill = new Path2D();
  for (const i of set) {
    const x = map.cx[i], y = map.cy[i];
    fill.moveTo(x + CX[0] * s, y + CY[0] * s); for (let c = 1; c < 6; c++) fill.lineTo(x + CX[c] * s, y + CY[c] * s); fill.closePath();
    for (let d = 0; d < 6; d++) {
      const j = map.nb[i * 6 + d]; if (j >= 0 && set.has(j)) continue;
      const [a, b] = DIR_EDGE[d];
      edge.moveTo(x + CX[a] * s, y + CY[a] * s); edge.lineTo(x + CX[b] * s, y + CY[b] * s);
    }
  }
  return { edge, fill };
}
// 城区徽章的位置：市中心附近的领土格，避开市中心正上方（横幅）、其他城市中心、奇观格；由近到远。位置为示意。
function placePlaques(c, list, centre) {
  const ds = sortedDistricts(c);
  if (!ds.length) return [];
  const map = app.map;
  if (centre < 0 || list.length < ds.length + 3) return ds.map((d, k) => ({ d, k, hex: -1 })); // 小城市：排成一行放在市中心格里
  const cx = map.cx[centre], cy = map.cy[centre], s = map.s;
  const cityHex = civ.hex.cityHex || [], wd = civ.hex.wonder || [];
  const cand = list.filter((i) => i !== centre && (cityHex[i] == null || cityHex[i] === c.adcode) && !wd[i]).map((i) => {
    const dx = map.cx[i] - cx, dy = map.cy[i] - cy;
    const north = dy < -s * 0.5 && Math.abs(dx) < s * 1.8 && dy > -s * 4.5; // 横幅下方
    return { i, d: Math.hypot(dx, dy) + (north ? 1e9 : 0) + (dy < 0 ? s * 0.3 : 0) };
  }).sort((a, b) => a.d - b.d);
  return ds.map((d, k) => ({ d, k, hex: cand[k] && cand[k].d < 1e9 ? cand[k].i : -1 }));
}
function sortedDistricts(c) { return [...(c.districts || [])].sort((a, b) => b.level - a.level || b.score - a.score).slice(0, 8); }

function drawCity(ctx, map) {
  const k = map.k, s = map.s, R = s * k, now = performance.now();
  const t = (now - cur.t0) / 1000, live = now < pulseUntil;
  const col = provColor(cur.c.prov);
  // 领土：淡色铺底 + 发光描边（前 3.4 s 流动）
  ctx.save();
  ctx.scale(k, k); ctx.translate(-map.ox, -map.oy);
  if (cur.set.size) { // 领土外压暗（偶奇规则：视口矩形 − 领土）
    const [x0, y0, x1, y1] = map.viewWorld(4); const p = new Path2D(); p.rect(x0, y0, x1 - x0, y1 - y0); p.addPath(cur.edges.fill);
    ctx.fillStyle = 'rgba(6,10,18,0.5)'; ctx.fill(p, 'evenodd');
  }
  ctx.fillStyle = hexA(col, 0.10); ctx.fill(cur.edges.fill);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const glow = live ? 0.75 + 0.25 * Math.sin(t * 2 * Math.PI / 1.1) : 0.8;
  ctx.strokeStyle = hexA(col, 0.16 * glow); ctx.lineWidth = 12 / k; ctx.stroke(cur.edges.edge);
  ctx.strokeStyle = hexA(col, 0.34 * glow); ctx.lineWidth = 6 / k; ctx.stroke(cur.edges.edge);
  ctx.strokeStyle = 'rgba(52,34,10,0.9)'; ctx.lineWidth = 2.6 / k; ctx.stroke(cur.edges.edge);
  ctx.strokeStyle = 'rgba(255,240,200,0.8)'; ctx.lineWidth = 1.2 / k;
  if (live) { ctx.setLineDash([9 / k, 6 / k]); ctx.lineDashOffset = -t * 22 / k; }
  ctx.stroke(cur.edges.edge);
  ctx.restore();

  const hits = []; const taken = [];
  const W = map.W, H = map.H;
  const onScreen = (x, y, m = 40) => x > -m && y > -m && x < W + m && y < H + m;
  const overlaps = (r) => taken.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
  // 横幅（放大，位于市中心格上方）
  let bannerRect = null;
  const cxy = cur.centre >= 0 ? map.w2s(map.cx[cur.centre], map.cy[cur.centre]) : (isFinite(cur.c.lon) ? map.lonlat2s(cur.c.lon, cur.c.lat) : null);
  if (cxy) {
    const b = cur.banner || (cur.banner = bannerSprite(cur.c, col, map.dpr));
    const ob = app.banners?.boxes?.()?.find((q) => q.ad === cur.ad); // 旗标模块画的本市旗标：盖在它上面
    const sc = Math.min(1, (W - 16) / b.w), bw = b.w * sc, bh = b.h * sc; // 手机：横幅比屏幕宽时整体缩小
    const bx = Math.max(8, Math.min(W - 8 - bw, ob ? (ob.x0 + ob.x1) / 2 - bw / 2 : cxy[0] - bw / 2)), by = Math.max(8, ob ? ob.y0 - b.tabH * sc - 6 : cxy[1] - Math.max(10, R * 0.35) - bh);
    bannerRect = { x0: bx - 4, y0: by - 4, x1: bx + bw + 4, y1: by + bh + 4, sc };
    taken.push(bannerRect);
  }
  // 城区徽章
  const pr = Math.max(9, Math.min(22, R * 0.42));
  const rowN = cur.plaques.filter((p) => p.hex < 0).length;
  let rowK = 0;
  for (const p of cur.plaques) {
    let x, y;
    if (p.hex >= 0) [x, y] = map.w2s(map.cx[p.hex], map.cy[p.hex]);
    else if (cxy) { const rr = Math.max(9, Math.min(15, R * 0.3)); x = cxy[0] + (rowK - (rowN - 1) / 2) * rr * 2.1; y = cxy[1] + R * 0.35 + rr; rowK++; drawPlaque(ctx, x, y, rr, p, false); hits.push({ k: p.k, x0: x - rr, x1: x + rr, y0: y - rr, y1: y + rr }); taken.push({ x0: x - rr, x1: x + rr, y0: y - rr, y1: y + rr }); continue; }
    else continue;
    if (!onScreen(x, y)) continue;
    const label = R > 26;
    const r = drawPlaque(ctx, x, y, pr, p, label);
    hits.push({ k: p.k, ...r }); taken.push(r);
  }
  // 每格小标签：格内人口 · 主要土地覆盖（手机只给人口最多的 5 格）
  if (R >= 15 && CV?.hexInfo) {
    const HI = CV.hexInfo, plaqueHex = new Set(cur.plaques.map((p) => p.hex));
    let hs = cur.list.filter((i) => i !== cur.centre && !plaqueHex.has(i));
    hs.sort((a, b) => (HI.pop[b] || 0) - (HI.pop[a] || 0));
    if (isPhone()) hs = hs.slice(0, 5);
    ctx.font = `${R > 30 ? 10 : 9}px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.textBaseline = 'middle';
    for (const i of hs) {
      const [x, y0] = map.w2s(map.cx[i], map.cy[i]); if (!onScreen(x, y0, 10)) continue;
      if (!(HI.pop[i] >= 100)) continue; // 不足 100 人的格（山地、水边）不标
      const lc = HI.lcKeys[HI.lc[i]]; const lcI = LC[lc];
      const txt = `👥${HI.pop[i] != null ? '≈' + shortPop(HI.pop[i]) : '—'}${lcI ? '│' + lcI[0] + HI.lcShare[i] + '%' : ''}`;
      const w = ctx.measureText(txt).width + 10, h = R > 30 ? 16 : 14;
      const y = y0 + R * 0.38;
      const rr = { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 };
      if (overlaps(rr)) continue;
      taken.push(rr);
      ctx.fillStyle = 'rgba(8,12,18,0.86)'; ctx.strokeStyle = 'rgba(201,164,92,0.7)'; ctx.lineWidth = 1;
      roundRect(ctx, rr.x0, rr.y0, w, h, h / 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#f3e6c4'; ctx.textAlign = 'center'; ctx.fillText(txt, x, y + 0.5);
    }
  }
  // 资源行悬停 / 点击时的光圈
  if (cur.ring && now - cur.ring.t0 < 4000) {
    const a = 0.5 + 0.5 * Math.sin((now - cur.ring.t0) / 160);
    ctx.strokeStyle = `rgba(255,233,168,${0.5 + 0.5 * a})`; ctx.lineWidth = 2.5;
    for (const i of cur.ring.hexes) { const [x, y] = map.w2s(map.cx[i], map.cy[i]); ctx.beginPath(); ctx.arc(x, y, R * (0.75 + 0.15 * a), 0, Math.PI * 2); ctx.stroke(); }
    map.requestFrame();
  }
  if (cxy && cur.banner) { const b = cur.banner; ctx.drawImage(b.cv, Math.round(bannerRect.x0 + 4), Math.round(bannerRect.y0 + 4), b.w * bannerRect.sc, b.h * bannerRect.sc); }
  cur.hits = hits;
}
function drawPlaque(ctx, x, y, r, p, label) {
  const [ic, col] = DISTRICT[p.d.type] || ['⬡', '#678'];
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1.5;
  ctx.beginPath(); for (let c = 0; c < 6; c++) { const a = Math.PI / 180 * (60 * c - 90); const px = x + r * Math.cos(a), py = y + r * Math.sin(a); c ? ctx.lineTo(px, py) : ctx.moveTo(px, py); } ctx.closePath();
  const g = ctx.createLinearGradient(0, y - r, 0, y + r); g.addColorStop(0, shade(col, 1.25)); g.addColorStop(1, shade(col, 0.7));
  ctx.fillStyle = g; ctx.fill(); ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#ecd08e'; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.font = `${Math.round(r * 1.0)}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff'; ctx.fillText(ic, x, y + 1);
  let box = { x0: x - r, x1: x + r, y0: y - r, y1: y + r };
  if (label) {
    const lq = districtLQ(p.d);
    const txt = shortDistrict(p.d) + (lq && lq.res === 'city' ? ` ×${lq.lq.toFixed(1)}` : '');
    ctx.font = '600 11px "Noto Serif SC", "Songti SC", serif';
    const w = ctx.measureText(txt).width + 12, h = 17, ly = y + r + 3;
    ctx.fillStyle = 'rgba(10,14,20,0.9)'; ctx.strokeStyle = 'rgba(201,164,92,0.8)'; ctx.lineWidth = 1;
    roundRect(ctx, x - w / 2, ly, w, h, 3); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#f6dc96'; ctx.fillText(txt, x, ly + h / 2 + 0.5);
    box = { x0: Math.min(x - r, x - w / 2), x1: Math.max(x + r, x + w / 2), y0: y - r, y1: ly + h };
  }
  ctx.restore();
  return box;
}
const shortDistrict = (d) => d.label || DISTRICT[d.type]?.[2] || d.type;
// 放大的城市横幅：左侧省色块（人口）· 市名 · 右侧最强城区徽章；上方名片标签
function bannerSprite(c, col, dpr) {
  const name = (c.adcode === 110000 ? '★ ' : '') + c.name.replace(/特别行政区$/, '');
  const pop = shortPop(c.pop?.value);
  const top = sortedDistricts(c)[0];
  const tab = c.specialty?.title || '';
  const m = document.createElement('canvas').getContext('2d');
  m.font = '700 16px "Noto Serif SC", "Songti SC", serif'; const nw = m.measureText(name).width;
  m.font = '700 12px system-ui, sans-serif'; const pw = Math.max(34, m.measureText(pop).width + 14);
  m.font = '700 9px system-ui, sans-serif'; const tw = tab ? m.measureText(tab).width + 14 : 0;
  const ys = YIELDS.filter(([k]) => noFaith(k) && isN(c.yields?.[k])).map(([k, , ic, col]) => [ic, fmtY(c.yields[k]), col]);
  m.font = '600 11px system-ui, sans-serif';
  const yw = ys.reduce((s2, [, v]) => s2 + m.measureText(v).width + 30, 4);
  const H = 30, capW = pw + 8, medW = top ? 30 : 6, tabH = tab ? 14 : 0, YH = ys.length ? 19 : 0;
  const w = Math.ceil(Math.max(capW + nw + 22 + medW, yw + 16)), h = tabH + H + YH + 6;
  const cv = document.createElement('canvas'); cv.width = Math.ceil(w * dpr); cv.height = Math.ceil(h * dpr);
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const y0 = tabH;
  if (tab) { // 名片标签
    const tx = capW + 6;
    g.fillStyle = top ? (DISTRICT[top.type]?.[1] || '#8a6d34') : '#8a6d34';
    roundRect(g, tx, 0, tw, tabH + 4, 3); g.fill();
    g.fillStyle = '#fff'; g.font = '700 9px system-ui, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText(tab, tx + 7, tabH / 2 + 0.5);
  }
  // 金框
  const fr = g.createLinearGradient(0, y0, 0, y0 + H); fr.addColorStop(0, '#fff4c4'); fr.addColorStop(0.5, '#e6bd55'); fr.addColorStop(1, '#8d6418');
  g.fillStyle = fr; roundRect(g, 0, y0, w, H, 6); g.fill();
  const face = g.createLinearGradient(0, y0, 0, y0 + H); face.addColorStop(0, '#2b3849'); face.addColorStop(0.55, '#18212d'); face.addColorStop(1, '#0e141b');
  g.fillStyle = face; roundRect(g, 2, y0 + 2, w - 4, H - 4, 5); g.fill();
  // 下层：六项产出
  if (YH) {
    const yx0 = Math.round((w - yw) / 2), yy = y0 + H - 2;
    g.fillStyle = '#5a4520'; roundRect(g, yx0 - 1, yy, yw + 2, YH + 1, 4); g.fill();
    g.fillStyle = 'rgba(10,14,20,0.95)'; roundRect(g, yx0, yy, yw, YH, 4); g.fill();
    let x = yx0 + 6; g.textBaseline = 'middle'; g.textAlign = 'left';
    ys.forEach(([ic, v], j) => {
      g.font = '11px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'; g.fillStyle = '#fff'; g.fillText(ic, x, yy + YH / 2 + 1); x += 15;
      g.font = '600 11px system-ui, sans-serif'; g.fillStyle = '#ece2c8'; g.fillText(v, x, yy + YH / 2 + 1); x += m.measureText(v).width + 6;
      if (j < ys.length - 1) { g.fillStyle = 'rgba(201,164,92,0.6)'; g.fillRect(x + 1, yy + YH / 2 - 1.5, 3, 3); } x += 9;
    });
  }
  // 指针
  const py = y0 + H + YH - 1;
  g.fillStyle = '#e6bd55'; g.beginPath(); g.moveTo(w / 2 - 6, py); g.lineTo(w / 2 + 6, py); g.lineTo(w / 2, py + 6); g.closePath(); g.fill();
  // 左侧省色块
  g.save(); roundRect(g, 2, y0 + 2, w - 4, H - 4, 5); g.clip();
  g.fillStyle = col; g.beginPath(); g.moveTo(0, y0); g.lineTo(capW, y0); g.lineTo(capW + 7, y0 + H / 2); g.lineTo(capW, y0 + H); g.lineTo(0, y0 + H); g.closePath(); g.fill();
  const gl = g.createLinearGradient(0, y0, 0, y0 + H / 2); gl.addColorStop(0, 'rgba(255,255,255,0.35)'); gl.addColorStop(1, 'rgba(255,255,255,0.04)');
  g.fillStyle = gl; g.fillRect(0, y0, capW + 7, H / 2);
  g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(capW, y0); g.lineTo(capW + 7, y0 + H / 2); g.lineTo(capW, y0 + H); g.stroke();
  g.restore();
  g.fillStyle = '#fff'; g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = 'rgba(0,0,0,0.7)'; g.shadowBlur = 2; g.fillText(pop, capW / 2 + 1, y0 + H / 2 + 0.5); g.shadowBlur = 0;
  g.fillStyle = '#ecd08e'; g.font = '700 16px "Noto Serif SC", "Songti SC", serif'; g.textAlign = 'left'; g.fillText(name, capW + 12, y0 + H / 2 + 1);
  if (top) { // 右侧城区徽章
    const [ic, dc] = DISTRICT[top.type] || ['⬡', '#678']; const mx = w - 17, my = y0 + H / 2;
    g.fillStyle = dc; g.beginPath(); g.arc(mx, my, 10.5, 0, Math.PI * 2); g.fill(); g.strokeStyle = '#ecd08e'; g.lineWidth = 1.4; g.stroke();
    g.font = '12px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'; g.textAlign = 'center'; g.fillStyle = '#fff'; g.fillText(ic, mx, my + 1);
  }
  return { cv, w, h, tabH };
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function hexRgb(c) { const m = /^#?([0-9a-f]{6})$/i.exec(c); if (!m) { const n = /rgba?\(([^)]+)\)/.exec(c); return n ? n[1].split(',').slice(0, 3).map(Number) : [201, 164, 92]; } const v = parseInt(m[1], 16); return [v >> 16, (v >> 8) & 255, v & 255]; }
function hexA(c, a) { const [r, g, b] = hexRgb(c); return `rgba(${r},${g},${b},${a})`; }
function shade(c, f) { const [r, g, b] = hexRgb(c).map((v) => Math.max(0, Math.min(255, Math.round(v * f)))); return `rgb(${r},${g},${b})`; }

// ================= 数据取用 =================
function grp(g) { // 七普组（ind/occ/edu/eth）：本市或全省值 + 口径
  const x = cur?.x; if (!x) return null;
  const res = x.res?.[g]; if (!res) return null;
  const v = res === 'city' ? x[g] : CV.provinces?.[cur.c.prov]?.[g];
  return v ? { v, res } : null;
}
const X = (k) => cur?.x?.x?.[k];
const NAT = (k) => CV?.national?.[k];
function districtLQ(d) {
  const m = D_IND[d.type]; const G = grp('ind'); if (!m || !G) return null;
  const s = sum(...m.keys.map((k) => G.v[k])), n = sum(...m.keys.map((k) => NAT(k)));
  if (!isN(s) || !n) return null;
  const emp = G.v.empSample ? G.v.empSample * 10 : null;
  return { lq: s / n, share: s, nat: n, res: G.res, label: m.label, jobs: emp ? s * emp : null };
}
function listedLQ(key) {
  const a = X('cities.listedA'), v = X(key) || 0, na = NAT('cities.listedA'), nv = NAT(key);
  if (!a || a < 10 || !na || !nv) return null;
  return { n: v, a, lq: (v / a) / (nv / na), share: v / a, nat: nv / na };
}
function lqChip(lq, res) {
  if (!isN(lq)) return '';
  const cls = lq >= 1.25 ? 'hi' : lq <= 0.75 ? 'lo' : '';
  return `<span class="cv-lq ${cls}${res === 'province' ? ' prov' : ''}" title="${res === 'province' ? '全省口径（本市无公开分行业数据）' : '本市占比 ÷ 全国占比'}">${res === 'province' ? '省 ' : ''}×${lq >= 10 ? lq.toFixed(0) : lq.toFixed(1)}</span>`;
}
function resNote(res, what) {
  if (res === 'city') return '';
  return `<div class="cv-note warn">⚠ 本市没有公开的七普${what}分市数据，下面用<b>全省</b>构成代替，不代表本市。</div>`;
}
function largestRemainder(vals, N) {
  const tot = vals.reduce((s, v) => s + (v || 0), 0); if (!tot) return vals.map(() => 0);
  const raw = vals.map((v) => ((v || 0) / tot) * N), cnt = raw.map(Math.floor);
  let rest = N - cnt.reduce((s, v) => s + v, 0);
  raw.map((v, k) => [v - cnt[k], k]).sort((a, b) => b[0] - a[0]).slice(0, rest).forEach(([, k]) => cnt[k]++);
  return cnt;
}

// ================= 右侧面板 =================
function buildDock() {
  dock = document.createElement('aside'); dock.id = 'cityview'; dock.className = 'cv-dock hidden'; dock.setAttribute('aria-label', '城市视图');
  dock.innerHTML = '<div class="cv-grip" title="拖动调整高度"></div><button class="cv-close" aria-label="关闭城市视图（Esc）" title="关闭（Esc）">×</button><div class="cv-scroll"></div>';
  document.body.appendChild(dock);
  dock.querySelector('.cv-close').onclick = () => closeCity();
  const sc = dock.querySelector('.cv-scroll');
  sc.addEventListener('scroll', spy, { passive: true });
  dock.addEventListener('click', onDockClick);
  dock.addEventListener('mouseover', onDockHover);
  dock.addEventListener('focusin', onDockHover);
  dock.addEventListener('mouseout', (e) => { const r = e.target.closest('[data-cv-ring]'); if (r && cur) { cur.ring = null; app.map.requestFrame(); } });
  // 手机：拖动把手调整抽屉高度，向下拖到底关闭
  const grip = dock.querySelector('.cv-grip'); let drag = null;
  grip.addEventListener('pointerdown', (e) => { if (!isPhone()) return; drag = { y: e.clientY, h: dock.offsetHeight }; grip.setPointerCapture(e.pointerId); });
  grip.addEventListener('pointermove', (e) => { if (!drag) return; const h = Math.max(80, Math.min(window.innerHeight - 60, drag.h - (e.clientY - drag.y))); dock.style.height = h + 'px'; });
  const end = () => { if (!drag) return; const h = dock.offsetHeight; drag = null; if (h < window.innerHeight * 0.2) { dock.style.height = ''; closeCity(); } };
  grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
}
function layoutDock() {
  const d = dockSize();
  document.body.style.setProperty('--cv-w', (isPhone() ? 0 : d.w) + 'px');
  if (!isPhone()) dock.style.height = '';
}
function onDockClick(e) {
  const tab = e.target.closest('[data-cv-tab]');
  if (tab) { e.preventDefault(); const sec = dock.querySelector('#cv-s-' + tab.dataset.cvTab); const sc = dock.querySelector('.cv-scroll'); const tabs = dock.querySelector('.cv-tabs'); if (sec) sc.scrollTo({ top: sec.offsetTop - tabs.offsetHeight - 12, behavior: 'smooth' }); return; }
  const pr = e.target.closest('[data-cv-prov]');
  if (pr) { e.preventDefault(); const ad = +pr.dataset.cvProv; closeCity({ restore: false }); if (app.openProvince) app.openProvince(ad); else app.focusPlace({ kind: 'province', ad }); return; }
  const ring = e.target.closest('[data-cv-ring]');
  if (ring && cur) { const hs = ring.dataset.cvRing.split(',').map(Number).filter((i) => i >= 0); if (hs.length) { const map = app.map; const [cx, cy] = [map.cx[hs[0]], map.cy[hs[0]]]; const r = viewRect(map); animateCam(cx - (r.x0 + r.x1) / 2 / map.k, cy - (r.y0 + r.y1) / 2 / map.k, map.k, 700); cur.ring = { hexes: hs, t0: performance.now() }; map.requestFrame(); } return; }
  const doc = e.target.closest('[data-cv-doc]');
  if (doc) { e.preventDefault(); app.openHelp?.('methods'); return; }
  const fig = e.target.closest('.cv-fig');
  if (fig) readout(fig);
}
function onDockHover(e) {
  const fig = e.target.closest('.cv-fig'); if (fig) { readout(fig); return; }
  const ring = e.target.closest('[data-cv-ring]');
  if (ring && cur) { const hs = ring.dataset.cvRing.split(',').map(Number).filter((i) => i >= 0); cur.ring = { hexes: hs, t0: performance.now() }; app.map.requestFrame(); }
}
function readout(fig) {
  const row = fig.closest('.cv-pict'); if (!row) return;
  row.querySelectorAll('.cv-fig.on').forEach((x) => x.classList.remove('on'));
  row.querySelectorAll(`.cv-fig[data-g="${fig.dataset.g}"]`).forEach((x) => x.classList.add('on'));
  const out = row.querySelector('.cv-read'); if (out) out.innerHTML = fig.dataset.read || '';
}
function spy() {
  const sc = dock.querySelector('.cv-scroll'), tabs = dock.querySelector('.cv-tabs'); if (!tabs) return;
  const y = sc.scrollTop + tabs.offsetHeight + 12;
  let on = TABS[0][0];
  for (const [id] of TABS) { const s = dock.querySelector('#cv-s-' + id); if (s && s.offsetTop <= y) on = id; }
  if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4) on = TABS[TABS.length - 1][0];
  tabs.querySelectorAll('[data-cv-tab]').forEach((b) => b.classList.toggle('on', b.dataset.cvTab === on));
}
function scrollToDistrict(k) {
  const el = dock.querySelector(`[data-cv-d="${k}"]`); if (!el) return;
  const sc = dock.querySelector('.cv-scroll'), tabs = dock.querySelector('.cv-tabs');
  sc.scrollTo({ top: el.offsetTop - tabs.offsetHeight - 8, behavior: 'smooth' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

function renderDock(c) {
  const sc = dock.querySelector('.cv-scroll');
  let html;
  try { html = headerHtml(c) + tabsHtml() + citizensHtml(c) + districtsHtml(c) + economyHtml(c) + workforceHtml(c) + resourcesHtml(c) + compareHtml(c) + footHtml(c); }
  catch (e) { console.warn('cityview render failed', e); html = headerHtml(c) + `<div class="cv-note warn">城市面板渲染出错：${esc(e.message)}</div>`; }
  sc.innerHTML = html;
  sc.scrollTop = 0;
  dock.style.setProperty('--pc', provColor(c.prov));
  dock.classList.remove('hidden'); document.body.classList.add('cv-open');
  dock.querySelectorAll('.cv-pict').forEach((row) => { const f = row.querySelector('.cv-fig'); if (f) readout(f); });
  spy();
}

function headerHtml(c) {
  const ns = isNoStats(c);
  const cos = store.counties.filter((x) => x.city === c.adcode && x.adcode !== c.adcode);
  const sub = cos.length ? `辖 ${cos.length} 个县级单位：${cos.slice(0, 6).map((x) => esc(x.name)).join('、')}${cos.length > 6 ? ' 等' : ''}` : (c.kind === 'direct-county' ? '县级单位（由省直辖）' : '');
  const sp = c.specialty;
  const top = sortedDistricts(c)[0];
  const badge = sp ? `<a class="cv-type" style="--dc:${DISTRICT[top?.type]?.[1] || '#8a6d34'}" ${sp.src ? `href="${esc(sp.src)}" target="_blank" rel="noopener"` : ''} title="${esc(sp.evidence || '')}${sp.derived ? '（由数据规则推导，不是公认别称）' : ''}">${DISTRICT[top?.type]?.[0] || '★'} ${esc(sp.title)}<small>${sp.derived ? '推导' : '来源 ›'}</small></a>` : '';
  const pop = c.pop, gdp = c.gdp;
  const gr = X('population.growth1020');
  const grHtml = isN(gr) ? `<span class="cv-gr ${gr >= 0 ? 'up' : 'down'}" title="七普（2020）较六普（2010）常住人口变化">${gr >= 0 ? '▲' : '▼'} ${Math.abs(gr).toFixed(1)}% <small>2010→2020</small></span>` : '';
  const gpcO = c.gdpPerCap || null, gpc = gpcO?.value ?? null;
  const natGpc = civ.nation?.gdp?.value && civ.nation?.pop?.value ? civ.nation.gdp.value * 1e8 / civ.nation.pop.value : null;
  const gm = gdpMethod(gdp?.method);
  const r = c.rank || {}, of = r.of || 367;
  const medals = [['人口', r.pop, r.ofBy?.pop || of], ['GDP', r.gdp, r.ofBy?.gdp || of], ['人均 GDP', r.gdpPerCap ?? cur.x?.rank?.gdpPerCap, r.ofBy?.gdpPerCap || CV?.rankOf?.gdpPerCap], ['人口增长', cur.x?.rank?.growth, CV?.rankOf?.growth]];
  const notes = (c.notes || []).map(noteZh);
  if (ns) notes.unshift('台湾省、香港、澳门暂无可比统计数据：产出、GDP、排名、七普构成显示为「—」或「无数据」，表示没有可比数据，不是零。');
  if (!territory.get(c.adcode)?.length) notes.push(hasHex(c) ? '本单位面积小于一格，在 25 km 网格上没有自己的格（地图只飞到中心点）。' : '本单位不在主网格内（南海诸岛等），地图上没有可显示的领土。');
  return `<header class="cv-hd">
    <div class="cv-kick">城市视图 · ${esc(kindName(c))}</div>
    <div class="cv-hrow"><div class="cv-crest" title="常住人口"><span>${esc(shortPop(pop?.value))}</span></div>
      <div class="cv-hname"><h1>${c.adcode === 110000 ? '<span class="cv-cap" title="首都">★</span>' : ''}${esc(c.name)}</h1><div class="cv-hsub">${sub}</div></div></div>
    <div class="cv-chips">${badge}<button class="cv-pchip" data-cv-prov="${c.prov}" title="打开${esc(c.provName)}">${esc(c.provName)}</button>${c.tierName ? `<span class="cv-tchip" title="第一财经·新一线城市研究所 2025 城市分级">${esc(c.tierName)}</span>` : ''}</div>
    ${notes.length ? `<div class="cv-notes">${notes.map((n) => `<div>⚠ ${esc(n)}</div>`).join('')}</div>` : ''}
    <div class="cv-head2">
      <div class="cv-stat"><div class="cv-sl">全市常住人口${pop?.year ? ` · ${pop.year}` : ''}</div><div class="cv-sv">${pop ? fmtPop(pop.value) : '无数据'}</div><div class="cv-ss">${grHtml}${pop ? ` <span class="cv-src">${srcZh(pop.src)}${pop.est ? ' · <b class="warn">估算</b>' : ''}${pop.scope ? `<div class="cv-scope">${esc(pop.scope)}</div>` : ''}</span>` : ''}</div></div>
      <div class="cv-stat"><div class="cv-sl">地区生产总值${gdp?.year ? ` · ${gdp.year}` : ''}</div><div class="cv-sv">${gdp ? fmtGdp(gdp.value) : ns ? '无可比数据' : '无数据'}</div><div class="cv-ss">${gpc ? `人均 <b title="${esc(gpcO.src)}">${gpcO.est ? '≈' : ''}${num(gpc / 1e4, 1)} 万元</b>${gpcO.est ? '<i class="cv-est" title="' + esc(gpcO.src + '：GDP 与人口年份不同，或 GDP 为推算值') + '">估</i>' : ''}${natGpc ? ` <small>（全国 ${num(natGpc / 1e4, 1)} 万）</small>` : ''}` : ''}${gdp ? ` <span class="cv-src">${srcZh(gdp.src)}${gm.warn || gm.low ? ` · <b class="warn">${esc(gm.label)}</b>` : ''}</span>` : ''}</div></div>
    </div>
    <div class="cv-medals">${medals.map(([l, k, n]) => `<div class="cv-medal ${!k ? 'none' : k <= 10 ? 'gold' : k <= 50 ? 'silver' : 'bronze'}" title="${esc(l)}：${k ? `全国第 ${k} / ${n}` : '无排名'}"><i>${k ? '#' + k : '—'}</i><span>${esc(l)}</span></div>`).join('')}</div>
    <div class="cv-medal-note">全国地级单位中的排名（港澳台、无数据者不排）。人口按 2025 年末常住人口排名（多数转引自各市统计公报，少数按全省余额估算）；人均 GDP 优先用官方公布值。人口增长 = 七普 ÷ 六普 − 1。</div>
  </header>`;
}
function tabsHtml() { return `<nav class="cv-tabs">${TABS.map(([id, l, ic]) => `<button data-cv-tab="${id}"><span>${ic}</span>${l}</button>`).join('')}</nav>`; }
const h3 = (id, ic, t, small = '') => `<h3 id="cv-s-${id}" class="cv-h3"><span class="cv-h3i">${ic}</span>${t}${small ? ` <small>${small}</small>` : ''}</h3>`;

// ---------- 市民 ----------
function figSvg(col, g, read, title) {
  return `<svg class="cv-fig" data-g="${g}" data-read="${esc(read)}" viewBox="0 0 14 24" tabindex="0" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title><circle cx="7" cy="5" r="3.6" fill="${col}"/><path d="M1.6 23v-8.2a5.4 5.4 0 0 1 10.8 0V23z" fill="${col}"/></svg>`;
}
function pictRow({ title, caption, groups, N, natGroups, readFn }) {
  const cnt = largestRemainder(groups.map((g) => g.v), N);
  const figs = groups.flatMap((g, k) => Array(cnt[k]).fill(figSvg(g.col, g.key, readFn(g), `${g.label} ${pc(g.share)}`))).join('');
  const nat = natGroups ? `<div class="cv-natbar" title="全国构成">${natGroups.map((g) => `<i style="flex:${Math.max(0, g.v || 0)};background:${g.col}" title="${esc(g.label)} ${pc(g.share)}"></i>`).join('')}</div><div class="cv-natl"><span>上：本地 · 条：全国</span></div>` : '';
  const leg = `<div class="cv-pleg">${groups.filter((g) => g.v > 0).map((g) => `<span><i style="background:${g.col}"></i>${esc(g.label)} ${pc(g.share, g.share < 0.1 ? 1 : 0)}</span>`).join('')}</div>`;
  return `<div class="cv-card2 cv-pict"><div class="cv-pt">${title}<small>${caption}</small></div><div class="cv-figs">${figs}</div>${nat}<div class="cv-read"></div>${leg}</div>`;
}
const oneIn = (s) => (s > 0 ? Math.max(1, Math.round(1 / s)) : null);
function citizensHtml(c) {
  const name = shortName(c.name);
  const occ = grp('occ'), edu = grp('edu'), eth = grp('eth');
  let out = h3('citizens', '👥', '市民', '七普 2020 · 常住人口');
  if (!cur.x) return out + `<div class="cv-note">城市视图明细未载入，只显示概况。</div>`;
  // 突出市民
  if (occ) {
    const gs = WORK.map(([key, label, col, f, desc]) => ({ key, label, col, desc, v: f(occ.v), n: f(CV.national) })).filter((g) => isN(g.v) && isN(g.n) && g.n > 0);
    const best = gs.filter((g) => g.v >= 0.01).sort((a, b) => b.v / b.n - a.v / a.n)[0];
    if (best) out += `<div class="cv-standout" style="--sc:${best.col}"><div class="cv-so-k">突出市民${occ.res === 'province' ? '（全省口径）' : ''}</div>${figSvg(best.col, 'x', '', best.label)}<div>${occ.res === 'city' ? esc(name) : esc(c.provName)}每 <b>${oneIn(best.v)}</b> 名就业者中就有 1 名<b style="color:${best.col}">${esc(best.label)}</b>，全国是每 ${oneIn(best.n)} 名 1 名 <span class="cv-lq hi">×${(best.v / best.n).toFixed(1)}</span><small>${esc(best.desc)}</small></div></div>`;
  }
  // 关键数据（带全国刻度）
  const rows = [];
  const P = (k) => X('population.' + k);
  const natP = (k) => NAT('population.' + k);
  if (isN(P('share65p'))) rows.push(['65 岁及以上', P('share65p') / 100, natP('share65p') / 100, 'pct', 0]);
  if (isN(P('share0_14'))) rows.push(['0–14 岁', P('share0_14') / 100, natP('share0_14') / 100, 'pct', 0]);
  if (isN(P('urbanRate2020'))) rows.push(['城镇化率', P('urbanRate2020') / 100, natP('urbanRate2020') / 100, 'pct', 0]);
  if (isN(P('growth1020'))) rows.push(['人口增长 2010→2020', P('growth1020') / 100, NAT('population.growth1020') / 100, 'pctS', 1]);
  if (edu && isN(edu.v.collegePer100k)) rows.push([`大学文化程度 / 10 万人${edu.res === 'province' ? '（全省）' : ''}`, edu.v.collegePer100k, NAT('collegePer100k'), 'int', 1]);
  if (edu && isN(edu.v.bachelorPlusShare25)) rows.push([`25 岁+ 本科及以上${edu.res === 'province' ? '（全省）' : ''}`, edu.v.bachelorPlusShare25, NAT('bachelorPlusShare25'), 'pct', 1]);
  if (edu && isN(edu.v.avgYears15)) rows.push([`平均受教育年限${edu.res === 'province' ? '（全省）' : ''}`, edu.v.avgYears15, NAT('avgYears15'), 'yr', 1]);
  if (eth && isN(eth.v.minorityShare)) rows.push([`少数民族占比${eth.res === 'province' ? '（全省）' : ''}${eth.v.topMinority ? ` · 最多：${eth.v.topMinority}` : ''}`, eth.v.minorityShare, NAT('minorityShare'), 'pct', 0]);
  if (isN(P('urbanCore2020'))) rows.push(['城区常住人口', P('urbanCore2020'), null, 'pop', 0]);
  const rowsHtml = !rows.length ? '' : `<div class="cv-card2">${rows.map(statRow).join('')}<div class="cv-small">刻度线 = 全国值。人口结构：七普（population 图层，各市公报 / citypopulation.de）；教育、民族：七普（census 图层）${edu?.res === 'city' ? '' : '，部分为全省值'}。没有中位年龄的分市数据，这里用 65 岁以上占比。</div></div>`;
  // 劳动力图示
  if (occ) {
    const tot = occ.v.occSample ? occ.v.occSample * 10 : null;
    const mk = (src) => WORK.map(([key, label, col, f, desc]) => ({ key, label, col, desc, v: f(src) || 0 }));
    const gs = mk(occ.v), ns = mk(CV.national); const ts = gs.reduce((s, g) => s + g.v, 0), tn = ns.reduce((s, g) => s + g.v, 0);
    gs.forEach((g, k) => { g.share = g.v / ts; g.nat = ns[k].v / tn; }); ns.forEach((g) => { g.share = g.v / tn; });
    out += pictRow({
      title: `劳动力 · 按职业${occ.res === 'province' ? '（全省）' : ''}`, caption: tot ? `每个人形 ≈ ${shortPop(tot / 20)} 名就业者` : '20 个人形', groups: gs, N: 20, natGroups: ns,
      readFn: (g) => `${occ.res === 'city' ? esc(name) : esc(c.provName)}每 ${oneIn(g.share) ?? '—'} 名就业者中有 1 名<b style="color:${g.col}">${esc(g.label)}</b>（全国每 ${oneIn(g.nat) ?? '—'} 名）<small>${esc(g.desc)} · 占 ${pc(g.share)}</small>`,
    }) + resNote(occ.res, '职业');
  } else out += `<div class="cv-note">没有分职业就业数据${isNoStats(c) ? '（七普不覆盖港澳台）' : ''}——不画成零。</div>`;
  // 年龄
  const ages = AGES.map(([key, label, col, f]) => ({ key, label, col, v: f(cur.x.x || {}) }));
  if (ages.every((g) => isN(g.v))) {
    const nat = AGES.map(([key, label, col]) => ({ key, label, col, v: null }));
    const natSrc = { 'population.share0_14': natP('share0_14'), 'population.share15_59': natP('share15_59'), 'population.share60p': natP('share60p'), 'population.share65p': natP('share65p'), 'population.share80p': natP('share80p') };
    AGES.forEach(([, , , f], k) => { nat[k].v = f(natSrc); });
    const t = ages.reduce((s, g) => s + g.v, 0), tn = nat.reduce((s, g) => s + (g.v || 0), 0);
    ages.forEach((g, k) => { g.share = g.v / t; g.nat = nat[k].v / tn; }); nat.forEach((g) => { g.share = g.v / tn; });
    const p20 = P('pop2020');
    out += pictRow({ title: '世代 · 年龄结构', caption: p20 ? `每个人形 ≈ ${shortPop(p20 / 10)} 人（七普）` : '10 个人形', groups: ages, N: 10, natGroups: nat,
      readFn: (g) => `<b style="color:${g.col}">${esc(g.label)}</b> 占 ${pc(g.share)}（全国 ${pc(g.nat)}）` });
  }
  // 教育
  if (edu && isN(edu.v.collegePer100k) && isN(edu.v.primaryPer100k)) {
    const gs = EDU.map(([key, label, col, f]) => ({ key, label, col, v: f(edu.v) }));
    const ns = EDU.map(([key, label, col, f]) => ({ key, label, col, v: f(CV.national) }));
    gs.forEach((g, k) => { g.share = g.v / 1e5; g.nat = ns[k].v / 1e5; }); ns.forEach((g) => { g.share = g.v / 1e5; });
    out += pictRow({ title: `受教育程度${edu.res === 'province' ? '（全省）' : ''}`, caption: '每个人形 = 1 万人 / 10 万人（含儿童）', groups: gs, N: 10, natGroups: ns,
      readFn: (g) => `每 10 万人中 <b style="color:${g.col}">${esc(g.label)}</b> ${num(g.v)} 人（全国 ${num(g.nat * 1e5)}）` }) + resNote(edu.res, '受教育程度');
  }
  out += rowsHtml; // 原作次序：先人形图（劳动力 / 世代 / 教育），再刻度行
  // 下辖区县
  const cos = store.counties.filter((x) => x.city === c.adcode && x.adcode !== c.adcode);
  if (cos.length) {
    const cp = CV.countyPop || {};
    const rows2 = cos.map((x) => ({ x, p: cp[x.adcode] })).sort((a, b) => (b.p || 0) - (a.p || 0));
    const max = Math.max(1, ...rows2.map((r) => r.p || 0));
    out += `<div class="cv-card2"><div class="cv-pt">下辖区县 <small>七普常住人口 · 面积为边界面积</small></div><table class="cv-t"><thead><tr><th>区县</th><th>人口</th><th>人/km²</th></tr></thead><tbody>${rows2.slice(0, 10).map(({ x, p }) => `<tr><td>${esc(x.name)}<i class="cv-pbar" style="width:${(100 * (p || 0) / max).toFixed(0)}%"></i></td><td class="n">${p ? shortPop(p) : '—'}</td><td class="n">${p && x.areaKm2 ? num(p / x.areaKm2) : '—'}</td></tr>`).join('')}</tbody></table>${rows2.length > 10 ? `<div class="cv-small">另有 ${rows2.length - 10} 个区县。</div>` : ''}</div>`;
  }
  return out;
}
function statRow([label, v, nat, fmt, good]) {
  const f = (x) => (!isN(x) ? '—' : fmt === 'pct' ? pc(x) : fmt === 'pctS' ? (x >= 0 ? '+' : '') + pc(x) : fmt === 'yr' ? x.toFixed(1) + ' 年' : fmt === 'pop' ? fmtPop(x) : num(x));
  const max = Math.max(Math.abs(v), Math.abs(nat || 0)) * 1.35 || 1;
  const cls = good && isN(nat) ? (v >= nat ? 'good' : 'bad') : '';
  const meter = isN(nat) ? `<span class="cv-meter ${cls}"><i style="width:${Math.max(0, Math.min(100, (100 * Math.max(0, v)) / max)).toFixed(1)}%"></i><b style="left:${Math.max(0, Math.min(100, (100 * Math.max(0, nat)) / max)).toFixed(1)}%"></b></span>` : '';
  return `<div class="cv-row"><span class="cv-rl">${esc(label)}</span><span class="cv-rv">${f(v)}${isN(nat) ? `<small>全国 ${f(nat)}</small>` : ''}</span>${meter}</div>`;
}

// ---------- 城区 ----------
function districtsHtml(c) {
  const ds = sortedDistricts(c);
  let out = h3('districts', '⬡', '城区', `${(c.districts || []).length} 个 · 按公开规则判定`);
  const sp = c.specialty;
  const ind = grp('ind');
  if (sp) out += `<div class="cv-lead">城市名片 <b class="cv-type-t" style="color:${DISTRICT[ds[0]?.type]?.[1] || '#ecd08e'}">「${esc(sp.title)}」</b>${sp.derived ? '<span class="cv-badge" title="由数据规则推导，不是公认别称">推导</span>' : '<span class="cv-badge ok">有出处</span>'}：${esc(sp.evidence || '')}${sp.src ? ` · <a href="${esc(sp.src)}" target="_blank" rel="noopener">来源</a>` : ''}${(sp.alsoKnown || []).length ? ` · 又称 ${sp.alsoKnown.map((a) => a.src ? `<a href="${esc(a.src)}" target="_blank" rel="noopener">${esc(a.title)}</a>` : esc(a.title)).join('、')}` : ''}</div>`;
  if (ind) out += `<div class="cv-lead small">就业证据来自七普长表 10% 抽样就业人口${ind.res === 'city' ? `（本市约 ${shortPop((ind.v.empSample || 0) * 10)} 名就业者，按居住地计）` : '——<b class="warn">本市无分市数据，区位商用全省值</b>'}。区位商 ×LQ = 本地某行业就业占比 ÷ 全国占比。</div>`;
  if (!ds.length) out += '<div class="cv-note">没有达到规则门槛的城区。</div>';
  const rules = civ.civ?.districtRules?.rules || {};
  out += ds.map((d, k) => {
    const [ic, col, nm] = DISTRICT[d.type] || ['⬡', '#678', d.type];
    const lq = districtLQ(d);
    const facts = [];
    if (lq) {
      facts.push(['就业占比', `${pc(lq.share, lq.share < 0.01 ? 2 : 1)} <small>全国 ${pc(lq.nat, lq.nat < 0.01 ? 2 : 1)}</small>`]);
      if (lq.res === 'city' && lq.jobs) { facts.push(['就业人数', `≈ ${shortPop(lq.jobs)}`]); if (lq.lq > 1) facts.push(['高于常态', `≈ ${shortPop(lq.jobs - lq.jobs / lq.lq)}`]); }
    }
    const lst = (D_IND[d.type]?.listed || []).map(([key, l]) => { const r = listedLQ(key); return r ? `A 股${l} ${r.n} 家，占本市 A 股 ${pc(r.share)}（全国 ${pc(r.nat)}）${lqChip(r.lq)}` : ''; }).filter(Boolean);
    const rule = rules[d.type === 'holySite' ? 'holy' : d.type];
    return `<div class="cv-dcard" data-cv-d="${k}" style="--dc:${col}">
      <div class="cv-dh"><span class="cv-dhex">${ic}</span><div class="cv-dn"><b>${esc(d.label || nm)}</b><span class="cv-pips" title="证据强度 ${d.level} 级（得分 ${d.score}）">${'◆'.repeat(d.level)}${'◇'.repeat(Math.max(0, 3 - d.level))}</span>${lq ? `<div class="cv-dsub">${esc(lq.label)}</div>` : ''}</div>${lq ? lqChip(lq.lq, lq.res) : ''}</div>
      ${facts.length ? `<div class="cv-dfacts">${facts.map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('')}</div>` : ''}
      <div class="cv-dev"><span>证据</span>${esc(d.evidence)}</div>
      ${lst.length ? `<div class="cv-dev"><span>上市公司</span>${lst.join('；')}</div>` : ''}
      ${rule ? `<details class="cv-rule"><summary>判定规则</summary>${esc(rule)}</details>` : ''}
    </div>`;
  }).join('');
  // 最专业化的产业
  if (ind) {
    const keys = Object.keys(ind.v).filter((k) => /^ind/.test(k) && k !== 'indT' && isN(NAT(k)) && NAT(k) > 0);
    const emp = ind.v.empSample ? ind.v.empSample * 10 : null;
    const items = keys.map((k) => ({ k, s: ind.v[k], n: NAT(k), lq: ind.v[k] / NAT(k), label: indLabel(k), sub: k.startsWith('ind_') })).filter((r) => r.s >= (r.sub ? 0.002 : 0.005)).sort((a, b) => b.lq - a.lq).slice(0, 8);
    const lmax = Math.log(Math.max(2, ...items.map((r) => r.lq)));
    out += `<div class="cv-card2"><div class="cv-pt">最专业化的产业 <small>七普就业${ind.res === 'province' ? '，全省口径' : ''} · 占比 ≥ 0.5%（细分 ≥ 0.2%）</small></div>
      <table class="cv-t cv-spec"><thead><tr><th>行业</th><th>占比</th>${ind.res === 'city' && emp ? '<th>就业≈</th>' : ''}<th>×全国</th></tr></thead><tbody>${items.map((r) => `<tr><td><span class="cv-lqbar ${r.lq >= 1.25 ? 'hi' : ''}" style="width:${Math.max(4, (100 * Math.max(0, Math.log(r.lq))) / lmax).toFixed(0)}%"></span>${esc(r.label)}${r.sub ? '<small> 大类</small>' : ''}</td><td class="n">${pc(r.s, r.s < 0.01 ? 2 : 1)}</td>${ind.res === 'city' && emp ? `<td class="n">${shortPop(r.s * emp)}</td>` : ''}<td class="n"><b>${r.lq.toFixed(1)}</b></td></tr>`).join('')}</tbody></table></div>`;
  } else {
    // 没有七普行业数据：用 A 股上市公司构成（全部 370 个单位都有）
    const rows = [['cities.listedManuf', '制造业'], ['cities.listedFin', '金融业'], ['cities.listedIT', '信息技术'], ['cities.listedStar', '科创板']].map(([k, l]) => ({ l, r: listedLQ(k) })).filter((x) => x.r);
    if (rows.length) out += `<div class="cv-card2"><div class="cv-pt">上市公司构成 <small>没有七普行业数据时的替代证据（cities 图层，按注册地）</small></div><table class="cv-t"><thead><tr><th>A 股行业</th><th>家数</th><th>占比</th><th>×全国</th></tr></thead><tbody>${rows.map(({ l, r }) => `<tr><td>${l}</td><td class="n">${r.n}</td><td class="n">${pc(r.share)}</td><td class="n"><b>${r.lq.toFixed(1)}</b></td></tr>`).join('')}</tbody></table></div>`;
  }
  out += `<div class="cv-note">◆ 地图上的城区徽章位置为<b>示意</b>：按证据强度依次放在市中心附近的领土格上（避开横幅、奇观与其他城市），不代表真实园区位置。点徽章可跳到这里的说明。</div>`;
  out += `<details class="cv-rule"><summary>城区怎样判定</summary>${esc(civ.civ?.districtRules?.level || '')}。${esc(String(civ.civ?.districtRules?.notUsed || '').replace(/（[a-z]+）/g, ''))}。每个城区的具体门槛见卡片里的「判定规则」。区位商只是旁证：城区由 cities 图层的多源证据判定，不是单靠区位商。</details>`;
  return out;
}
function indLabel(k) { const f = CV.fields?.[k]; return (f?.label || k).replace(/^行业[A-Z] /, '').replace(/^行业大类：/, '').replace(/ ?就业占比$/, ''); }

// ---------- 经济 ----------
function economyHtml(c) {
  let out = h3('economy', '💰', '经济');
  const gdp = c.gdp, pop = c.pop, nat = civ.nation || {};
  const ns = isNoStats(c);
  const gShare = gdp?.value && nat.gdp?.value ? gdp.value / nat.gdp.value : null, pShare = pop?.value && nat.pop?.value ? pop.value / nat.pop.value : null;
  const gpc = c.gdpPerCap?.value ?? null, ngpc = nat.gdp?.value && nat.pop?.value ? nat.gdp.value * 1e8 / nat.pop.value : null;
  out += `<div class="cv-kfig"><div><span>GDP</span><b>${gdp ? fmtGdp(gdp.value) : '—'}</b><small>${c.rank?.gdp ? `第 ${c.rank.gdp} / ${c.rank.ofBy?.gdp || c.rank.of}` : ''}</small></div>
    <div><span>人均 GDP</span><b class="${gpc && ngpc ? (gpc >= ngpc ? 'good' : 'bad') : ''}">${gpc ? (c.gdpPerCap.est ? '≈' : '') + num(gpc / 1e4, 1) + ' 万元' : '—'}</b><small>${gpc && ngpc ? `全国的 ${(gpc / ngpc * 100).toFixed(0)}%` : ''}${c.rank?.gdpPerCap ? ` · 第 ${c.rank.gdpPerCap} / ${c.rank.ofBy?.gdpPerCap || c.rank.of}` : ''}${c.gdpPerCap?.est ? `<br>${esc(c.gdpPerCap.src)}，估` : ''}</small></div>
    <div><span>占全国 GDP</span><b>${gShare != null ? pc(gShare, 2) : '—'}</b><small>${pShare != null ? `人口占 ${pc(pShare, 2)}` : ''}</small></div></div>`;
  // 产出格 + 六维能力雷达图
  const y = c.yields || {}, pm = nat.pointMeaning || {};
  const pShareSafe = pShare && pShare > 0 ? pShare : null;
  const incVal = X('livelihood.income') ?? X('livelihood.incomeEst');
  const natInc = NAT('livelihood.income') || 41314;
  const livRatio = isN(incVal) && natInc ? incVal / natInc : (gpc && ngpc ? gpc / ngpc : null);
  const radarAxes = pShareSafe && !ns ? [
    { label: '食物', icon: '🌾', ratio: isN(y.food) ? (y.food / (nat.yields?.food || 1e5)) / pShareSafe : null, color: '#8fc95a' },
    { label: '生产力', icon: '⚙️', ratio: isN(y.production) ? (y.production / (nat.yields?.production || 1e5)) / pShareSafe : null, color: '#e0894a' },
    { label: '金币', icon: '💰', ratio: isN(y.gold) ? (y.gold / (nat.yields?.gold || 1e5)) / pShareSafe : null, color: '#f2c94c' },
    { label: '科技', icon: '🔬', ratio: isN(y.science) ? (y.science / (nat.yields?.science || 1e5)) / pShareSafe : null, color: '#6ab8e6' },
    { label: '文化', icon: '🎭', ratio: isN(y.culture) ? (y.culture / (nat.yields?.culture || 1e5)) / pShareSafe : null, color: '#c48ae0' },
    { label: isN(incVal) ? '收入' : '人均GDP', icon: '🏡', ratio: livRatio, color: '#78d4a2' },
  ] : null;
  out += `<div class="cv-ytiles">${YIELDS.filter(([k]) => noFaith(k)).map(([k, l, ic, col]) => `<div class="cv-yt" style="--yc:${col}" title="${esc(l)}：${esc(pm[k] || '')}"><span class="ic">${ic}</span><b>${fmtY(y[k])}</b><span>${l}</span><small>${c.rank?.[k] ? `第 ${c.rank[k]} / ${c.rank.of}` : '—'}</small></div>`).join('')}</div>
    ${radarAxes ? renderRadarSvg(radarAxes, { accent: provColor(c.prov), title: `${shortName(c.name)} · 人均六维画像`, note: '虚线为全国人均基准 ×1.0（对数刻度）' }) : ''}
    <div class="cv-small">产出点：全国每项合计 100,000 点（本图合成）。${esc(pm.gold || '')}。</div>`;
  if (!cur.x) return out;
  // 三次产业结构
  // 三次产业：优先 2025（economy.*Share2025），缺失回退 sectorYear 年
  const s25 = isN(X('economy.primaryShare2025')) && isN(X('economy.secondaryShare2025')) && isN(X('economy.tertiaryShare2025'));
  const p1 = X(s25 ? 'economy.primaryShare2025' : 'economy.primaryShare'), p2 = X(s25 ? 'economy.secondaryShare2025' : 'economy.secondaryShare'), p3 = X(s25 ? 'economy.tertiaryShare2025' : 'economy.tertiaryShare');
  const ind = grp('ind');
  if (isN(p1) && isN(p2) && isN(p3)) {
    out += `<div class="cv-card2"><div class="cv-pt">GDP 结构 · 三次产业 <small>${s25 ? 2025 : X('economy.sectorYear') || ''} 年 · 增加值占比（economy 图层）</small></div>${sectorBar([p1 / 100, p2 / 100, p3 / 100])}</div>`;
  } else if (ind && isN(ind.v.primaryShare)) {
    out += `<div class="cv-card2"><div class="cv-pt">就业结构 · 三次产业 <small>没有本市三次产业增加值；这里是七普就业构成${ind.res === 'province' ? '（全省）' : ''}，不是 GDP 构成</small></div>${sectorBar([ind.v.primaryShare, ind.v.secondaryShare, ind.v.tertiaryShare], [NAT('primaryShare'), NAT('secondaryShare'), NAT('tertiaryShare')])}</div>`;
  } else if (!ns) out += '<div class="cv-note">没有本市三次产业结构数据。</div>';
  // 要点
  const hl = [];
  const add = (ic, l, v, note = '') => { if (v != null && v !== '') hl.push(`<div class="cv-hl"><span class="ic">${ic}</span><span class="l">${l}</span><b>${v}</b>${note ? `<small>${note}</small>` : ''}</div>`); };
  add('🏭', '工业增加值', isN(X('economy.industryVA')) ? fmtGdp(X('economy.industryVA')) : null, '2024 年鉴');
  const fis25 = X('economy.fiscalRevenue2025'), fis = isN(fis25) ? fis25 : X('economy.fiscalRevenue2024');
  add('🏦', '一般公共预算收入', isN(fis) ? fmtGdp(fis) : null, isN(fis25) ? '2025' : '2024');
  const inc = X('livelihood.income') ?? X('livelihood.incomeEst');
  add('👛', '居民人均可支配收入', isN(inc) ? num(inc) + ' 元' : null, `${X('livelihood.incomeYear') || ''} 年公报${X('livelihood.income') == null ? '（城乡加权估算）' : ''}`);
  add('📈', 'A 股上市公司', X('cities.listedA') ? `${X('cities.listedA')} 家` : null, [X('cities.fortune500') ? `世界 500 强总部 ${X('cities.fortune500')} 家` : '', X('cities.listedStar') ? `科创板 ${X('cities.listedStar')}` : ''].filter(Boolean).join(' · '));
  add('⚙️', '国家先进制造业集群', X('cities.clusters') ? `${X('cities.clusters')} 个` : null, [X('cities.etdz') ? `经开区 ${X('cities.etdz')}` : '', X('cities.hitech') ? `高新区 ${X('cities.hitech')}` : ''].filter(Boolean).join(' · '));
  const capT = X('energy.capTotalMW');
  if (capT) {
    const mix = [['煤电', 'capCoalMW'], ['水电', 'capHydroMW'], ['核电', 'capNuclearMW'], ['风电', 'capWindMW'], ['光伏', 'capSolarMW']].map(([l, k]) => [l, X('energy.' + k)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([l, v]) => `${l} ${num(v / 1000, 1)} GW`).join(' · ');
    add('⚡', '电厂装机', `${num(capT / 1000, 1)} GW`, mix + '（energy 图层，按电厂点汇总）');
  }
  const ms = X('mining.mineralSites');
  if (ms) {
    const top = [['铁', 'sites_iron'], ['铜', 'sites_copper'], ['铝', 'sites_aluminium'], ['铅锌', 'sites_leadZinc'], ['锡', 'sites_tin'], ['钨', 'sites_tungsten'], ['锑', 'sites_antimony'], ['稀土', 'sites_rareEarth'], ['锂', 'sites_lithium'], ['金', 'sites_gold'], ['银', 'sites_silver'], ['磷钾', 'sites_fertilizer'], ['盐', 'sites_salt']].map(([l, k]) => [l, X('mining.' + k)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([l, v]) => `${l} ${v}`).join(' · ');
    add('⛏️', '矿山 / 矿床点', `${ms} 处`, `${X('mining.majorSites') ? `大型 ${X('mining.majorSites')} · ` : ''}${top}（点数，不是产量）`);
  }
  const gr = X('agriculture.grain');
  if (isN(gr) && !ns) {
    const live = [['猪', 'pigs', '头'], ['牛', 'cattle', '头'], ['羊', 'sheep', '只']].map(([l, k, u]) => [l, X('agriculture.' + k), u]).filter(([, v]) => v > 0).map(([l, v, u]) => `${l} ${shortPop(v)}${u}`).join(' · ');
    add('🌾', '粮食产量', `${shortPop(gr)} 吨`, `${live}（agriculture 图层模型值）`);
  }
  add('✈️', '机场旅客吞吐', X('transport.airportPax2025') ? `${shortPop(X('transport.airportPax2025'))} 人次` : null, '2025');
  add('⚓', '港口货物吞吐', X('transport.portCargo2025') ? `${num(X('transport.portCargo2025'))} 万吨` : null, X('transport.portTeu2025') ? `集装箱 ${num(X('transport.portTeu2025'))} 万 TEU · 2025` : '2025');
  add('🚄', '高铁 / 地铁', X('transport.hsrKm') || X('transport.metroKm') ? `${num(X('transport.hsrKm') || 0)} / ${num(X('transport.metroKm') || 0)} km` : null, 'OSM 线路里程');
  add('🎓', '普通高校', X('science.univCount') ? `${X('science.univCount')} 所` : null, X('science.univDoubleFirst') ? `双一流 ${X('science.univDoubleFirst')}` : '');
  add('🏛️', '世界遗产 / 5A 景区', X('culture.whs') || X('culture.a5') ? `${X('culture.whs') || 0} / ${X('culture.a5') || 0}` : null, X('culture.museum1') ? `一级博物馆 ${X('culture.museum1')}` : '');
  if (hl.length) out += `<div class="cv-card2"><div class="cv-pt">能源 · 矿产 · 农业 · 交通要点</div>${hl.join('')}</div>`;
  return out;
}
function sectorBar(v, nat) {
  const L = [['第一产业', '#7fbf3f'], ['第二产业', '#d9823b'], ['第三产业', '#4fa3e0']];
  return `<div class="cv-sector">${L.map(([l, col], k) => `<i style="flex:${Math.max(0.001, v[k])};background:${col}" title="${l} ${pc(v[k])}">${v[k] >= 0.08 ? pc(v[k], 0) : ''}</i>`).join('')}</div>
    ${nat ? `<div class="cv-natbar">${L.map(([l, col], k) => `<i style="flex:${nat[k] || 0};background:${col}" title="全国 ${l} ${pc(nat[k])}"></i>`).join('')}</div>` : ''}
    <div class="cv-pleg">${L.map(([l, col], k) => `<span><i style="background:${col}"></i>${l} ${pc(v[k])}${nat ? ` <small>全国 ${pc(nat[k])}</small>` : ''}</span>`).join('')}</div>`;
}

// ---------- 就业 ----------
const IND_ICON = { A: '🌾', B: '⛏️', C: '🏭', D: '⚡', E: '🏗️', F: '🛒', G: '🚚', H: '🍜', I: '💻', J: '🏦', K: '🏠', L: '💼', M: '🔬', N: '🌳', O: '🔧', P: '🎓', Q: '⚕️', R: '🎭', S: '🏛️' };
function workforceHtml(c) {
  let out = h3('workforce', '🏭', '就业', '七普长表 · 按居住地');
  const ind = grp('ind'), occ = grp('occ');
  if (!ind && !occ) return out + `<div class="cv-note">没有分行业 / 分职业就业数据${isNoStats(c) ? '（七普不覆盖港澳台）' : ''}。</div>`;
  if (ind) {
    const emp = ind.v.empSample ? ind.v.empSample * 10 : null;
    const secs = [...'ABCDEFGHIJKLMNOPQRS'].map((L) => ({ L, s: ind.v['ind' + L], n: NAT('ind' + L) })).filter((r) => isN(r.s)).sort((a, b) => b.s - a.s);
    out += resNote(ind.res, '行业') + `<div class="cv-bgrid">${secs.map((r) => { const lq = r.n ? r.s / r.n : null; return `<div class="cv-bld${lq >= 1.25 && ind.res === 'city' ? ' spec' : ''}" title="${esc(indLabel('ind' + r.L))}：占 ${pc(r.s)}，全国 ${pc(r.n)}"><span class="cv-bic">${IND_ICON[r.L] || '•'}</span><span class="cv-bn">${esc(indLabel('ind' + r.L))}</span><span class="cv-bv">${emp && ind.res === 'city' ? `≈${shortPop(r.s * emp)} · ` : ''}${pc(r.s, r.s < 0.01 ? 2 : 1)}</span>${lqChip(lq, ind.res)}</div>`; }).join('')}</div>
      <div class="cv-small">19 个行业门类的就业占比（七普长表 10% 抽样${emp && ind.res === 'city' ? '，人数 = 抽样人数 × 10 估算' : ''}）。金边 = 区位商 ≥ 1.25。七普按<b>居住地</b>统计就业者；城区证据另含按注册地统计的上市公司、园区等。</div>`;
  }
  if (occ) {
    const big = [['occ_mgr', '负责人'], ['occ_pro', '专业技术人员'], ['occ_clerk', '办事人员'], ['occ_service', '社会生产和生活服务人员'], ['occ_farm', '农林牧渔生产人员'], ['occ_prod', '生产制造及有关人员'], ['occ_other', '不便分类']];
    const mid = { occ_pro: ['occ_scientist', 'occ_engineerPro', 'occ_health', 'occ_teacher', 'occ_finance', 'occ_legal', 'occ_artist', 'occ_media', 'occ_agriTech'], occ_service: ['occ_retail', 'occ_hospitality', 'occ_transportSvc', 'occ_itService'], occ_farm: ['occ_farmer', 'occ_herder', 'occ_fisher', 'occ_forester'], occ_prod: ['occ_construction', 'occ_electronicsMaker', 'occ_apparelWorker', 'occ_textileWorker', 'occ_autoMaker', 'occ_driver', 'occ_miner'] };
    const lab = (k) => (CV.fields?.[k]?.label || k).replace(/^职业(中类)?：/, '').replace(/ 占比$/, '');
    const row = (k, l, sub) => { const s = occ.v[k], n = NAT(k); if (!isN(s)) return ''; return `<tr class="${sub ? 'sub' : ''}"><td>${sub ? '↳ ' : ''}${esc(l)}</td><td class="n">${pc(s, s < 0.01 ? 2 : 1)}</td><td class="n">${pc(n, n < 0.01 ? 2 : 1)}</td><td class="n">${n ? lqChip(s / n, occ.res) : ''}</td></tr>`; };
    out += `<div class="cv-card2"><div class="cv-pt">职业构成 <small>七普职业大类与中类${occ.res === 'province' ? '（全省）' : ''}</small></div><table class="cv-t"><thead><tr><th>职业</th><th>本地</th><th>全国</th><th>×</th></tr></thead><tbody>${big.map(([k, l]) => row(k, l) + (mid[k] || []).map((m) => row(m, lab(m), true)).join('')).join('')}</tbody></table></div>`;
  }
  return out;
}

// ---------- 资源 ----------
function resourcesHtml(c) {
  let out = h3('resources', '⛏️', '资源与奇观');
  const list = territory.get(c.adcode) || [];
  const res = civ.hex.resource || [];
  const by = new Map();
  for (const i of list) { const k = res[i]; if (!k) continue; let a = by.get(k); if (!a) by.set(k, (a = [])); a.push(i); }
  const order = { strategic: 0, luxury: 1, bonus: 2 };
  const items = [...by].map(([k, hs]) => ({ k, hs, meta: civ.resources?.[k] || { label: k }, nat: civ.nation?.resources?.[k] })).sort((a, b) => (order[a.meta.class] ?? 3) - (order[b.meta.class] ?? 3) || b.hs.length - a.hs.length);
  if (!list.length) out += '<div class="cv-note">本单位在 25 km 网格上没有自己的格，无法统计资源。</div>';
  else if (!items.length) out += `<div class="cv-note">领土 ${list.length} 格内没有标注资源。</div>`;
  else out += `<div class="cv-lead small">领土 ${list.length} 格中有 ${items.reduce((s, x) => s + x.hs.length, 0)} 格标注了资源（每格只标 1 种：战略 &gt; 奢侈 &gt; 加成）。悬停一行点亮地图上的格，点击飞过去。</div>
    <div class="cv-rlist">${items.map((x) => { const [cl, col] = RES_CLASS[x.meta.class] || ['', '#888']; const cn = [...new Set(x.hs.map((i) => store.countyOfHex(i)?.name).filter(Boolean))].slice(0, 3).join('、'); return `<button class="cv-rrow" data-cv-ring="${x.hs.join(',')}" title="${esc(x.meta.rule || '')}"><span class="cv-rmed" style="background:${col}">${cl}</span><span class="cv-rn"><b>${esc(x.meta.label)}</b><small>${esc(cn)}</small></span><span class="cv-rv">${x.hs.length} 格${x.nat ? `<small>全国 ${x.nat} 格的 ${(x.hs.length / x.nat * 100).toFixed(x.hs.length / x.nat >= 0.1 ? 0 : 1)}%</small>` : ''}</span><span class="cv-rgo">›</span></button>`; }).join('')}</div>
    <div class="cv-small">资源反映地理格局（按各领域门槛标注到格），不代表产量；门槛见每行的提示与「说明 → 资源」。</div>`;
  const ws = (c.wonders || []).map((id) => wonderById.get(id)).filter(Boolean);
  if (ws.length) out += `<div class="cv-card2"><div class="cv-pt">奇观 <small>全国按公开规则选出 ${civ.wonders?.length || 0} 座</small></div>${ws.map((w) => `<button class="cv-rrow" data-cv-ring="${w.hex ?? -1}"><span class="cv-rmed" style="background:#6a4a1c">🏆</span><span class="cv-rn"><b>${esc(w.name)}</b><small>${esc(WONDER_KIND[w.kind] || w.kind)} · ${esc(w.rule)}</small></span><span class="cv-rv">${w.rank ? `第 ${w.rank} 名` : ''}<small>${w.metric ? `${esc(METRIC_ZH[w.metric] || w.metric)} ${typeof w.value === 'number' ? num(w.value, 2) : esc(KIND_ZH[w.value] || w.value || '')}` : ''}</small></span><span class="cv-rgo">›</span></button>`).join('')}</div>`;
  else out += `<div class="cv-small">本市没有入选的奇观。</div>`;
  return out;
}

// ---------- 对比 ----------
function compareHtml(c) {
  let out = h3('compare', '⚖️', '对比', '人口最接近的城市');
  const p = c.pop?.value;
  if (!p || !c.rank?.pop) return out + '<div class="cv-note">没有可比的人口数据，无法列出相近城市。</div>';
  const peers = civ.cities.filter((x) => x.pop?.value && x.rank?.pop && !isNoStats(x)).sort((a, b) => Math.abs(Math.log(a.pop.value / p)) - Math.abs(Math.log(b.pop.value / p))).slice(0, 9).sort((a, b) => b.pop.value - a.pop.value);
  const val = (x) => { const o = CV?.cities?.[x.adcode]; const e = o?.res?.edu === 'city' ? o.edu?.collegePer100k : null; return { pop: x.pop.value, gpc: x.gdpPerCap?.value ?? null, gr: o?.x?.['population.growth1020'], col: e }; };
  const rows = peers.map((x) => ({ x, v: val(x) }));
  const mx = (k) => Math.max(...rows.map((r) => Math.abs(r.v[k] || 0))) || 1;
  const M = { pop: mx('pop'), gpc: mx('gpc'), gr: mx('gr'), col: mx('col') };
  const cell = (v, k, f) => (isN(v) ? `<td class="n"><span>${f(v)}</span><i class="cv-mbar${v < 0 ? ' neg' : ''}" style="width:${(100 * Math.abs(v) / M[k]).toFixed(0)}%"></i></td>` : '<td class="n">—</td>');
  out += `<div class="cv-card2"><table class="cv-t cv-cmp"><thead><tr><th>城市</th><th>人口</th><th>人均 GDP</th><th>增长</th><th>大学/10万</th></tr></thead><tbody>${rows.map(({ x, v }) => `<tr class="${x.adcode === c.adcode ? 'me' : ''}" ${x.adcode === c.adcode ? '' : `data-cv-open="${x.adcode}"`}><td>${esc(x.name)}<small>${esc(x.provName.replace(/(省|市|自治区|壮族|回族|维吾尔)+$/g, ''))}</small></td>${cell(v.pop, 'pop', shortPop)}${cell(v.gpc, 'gpc', (z) => num(z / 1e4, 1) + '万')}${cell(v.gr, 'gr', (z) => (z >= 0 ? '+' : '') + z.toFixed(0) + '%')}${cell(v.col, 'col', (z) => num(z))}</tr>`).join('')}</tbody></table>
    <div class="cv-small">人口：各城市 2025 年末常住人口（来源见城市页首）；增长：七普 ÷ 六普 − 1；大学/10万：只列有分市七普数据的城市。点一行打开该城市。</div></div>`;
  return out;
}
function footHtml(c) {
  const ids = ['civ', 'cities', 'census', 'population', 'economy', 'livelihood', 'energy', 'mining', 'agriculture', 'transport', 'terrain'];
  const src = ids.map((id) => store.meta(id)).filter(Boolean).map((m) => `${esc(m.title.replace(/（.*$/, ''))}${m.year ? ` ${esc(m.year)}` : ''}`).join(' · ');
  return `<footer class="cv-foot"><div>格上小标签：👥 格内人口（人口图层的格人口：WorldPop 栅格 / 县值摊分的估算）· 主要土地覆盖及其份额（ESA WorldCover）。每格约 541 km²，跨区县的格只归属格中心所在区县。</div><div>数据：${src}</div><div><a href="#" data-cv-doc>方法说明 ›</a></div></footer>`;
}

// ---------- 紧凑卡片（格子面板） ----------
function cardHtml(c, isCentre) {
  const y = c.yields || {};
  const d = (c.districts || []).slice(0, 8).map((x) => `<span class="cv-dchip" style="--dc:${DISTRICT[x.type]?.[1] || '#678'}" title="${esc(x.label)} ${x.level} 级：${esc(x.evidence)}">${DISTRICT[x.type]?.[0] || '⬡'}</span>`).join('');
  return `<div class="cv-card">
    <div class="cv-card-h"><span class="cv-card-name">${esc(c.name)}</span>${c.tierName ? `<span class="cv-tier">${esc(c.tierName)}</span>` : ''}</div>
    <div class="cv-card-sub">${isCentre ? '城市中心 · ' : '本格属于 · '}${esc(c.provName)}${c.specialty ? ` · <b>${esc(c.specialty.title)}</b>` : ''}</div>
    <div class="cv-mini-yields">${YIELDS.filter(([k]) => noFaith(k)).map(([k, l, ic]) => `<span title="${l}">${ic}${fmtY(y[k])}</span>`).join('')}</div>
    <div class="cv-card-kv"><span>人口 ${fmtPop(c.pop?.value)}${c.pop?.year ? `（${c.pop.year}）` : ''}</span><span>GDP ${fmtGdp(c.gdp?.value)}${c.gdp?.year ? `（${c.gdp.year}）` : ''}</span></div>
    ${d ? `<div class="cv-dchips">${d}</div>` : ''}
    <div class="cv-card-btns"><button class="cv-btn primary" data-cv-open="${c.adcode}">进入城市视图 ›</button><button class="cv-btn" data-cv-fly="${c.adcode}">显示领土</button>${myHighlight && !cur ? '<button class="cv-btn" data-cv-clear>取消高亮</button>' : ''}</div>
  </div>`;
}

const yTotal = (c) => { const v = Object.values(c.yields || {}); return v.length && v.every(isN) ? v.reduce((a, b) => a + b, 0) : null; };
// ---------- 城市列表 ----------
function openList() {
  const body = app.openModal(`<div class="cv-list"><h1>城市 <small>${civ.cities.length} 个地级单位（含直辖市、港澳台）</small></h1>
    <div class="cv-filters"><input type="search" class="cv-q" placeholder="筛选城市 / 省份…" value="${esc(listState.q)}">
    <div class="cv-tiers">${[['all', '全部'], ...TIERS.map((t) => [t, t.replace('城市', '')]), ['none', '未分级']].map(([v, l]) => `<button class="cv-tbtn${listState.tier === v ? ' on' : ''}" data-tier="${v}">${l}</button>`).join('')}</div></div>
    <div class="cv-tablewrap"><table class="cv-table"><thead></thead><tbody></tbody></table></div>
    <div class="muted cv-small">城市分级：第一财经 2025；人口、GDP 见各城市页的来源与年份；产出为本图合成的点数（全国 100,000 点）。点击表头排序，点击行打开城市视图。</div></div>`);
  const cols = [
    ['rank', '#', null], ['name', '城市', (c) => c.name], ['prov', '省份', (c) => c.provName], ['tier', '分级', (c) => c.tier ?? 99],
    ['pop', '人口（万）', (c) => c.pop?.value], ['gdp', 'GDP（亿元）', (c) => c.gdp?.value],
    ...YIELDS.filter(([k]) => noFaith(k)).map(([k, l, ic]) => [k, ic + l, (c) => c.yields?.[k]]),
    ['total', '总产出', (c) => yTotal(c)], ['districts', '城区', (c) => c.districts?.length || 0], ['wonders', '奇观', (c) => c.wonders?.length || 0],
  ];
  const thead = body.querySelector('thead'), tbody = body.querySelector('tbody');
  const render = () => {
    thead.innerHTML = `<tr>${cols.map(([k, l, f]) => `<th data-k="${k}" class="${f ? 'sortable' : ''}${listState.sort === k ? ' on' : ''}">${l}${listState.sort === k ? (listState.dir < 0 ? ' ▼' : ' ▲') : ''}</th>`).join('')}</tr>`;
    const q = listState.q.trim();
    let rows = civ.cities.filter((c) => (listState.tier === 'all' || (listState.tier === 'none' ? !c.tierName : c.tierName === listState.tier)) && (!q || c.name.includes(q) || c.provName.includes(q) || (c.specialty?.title || '').includes(q)));
    const f = cols.find((x) => x[0] === listState.sort)?.[2];
    if (f) rows.sort((a, b) => { const va = f(a), vb = f(b); if (va == null && vb == null) return 0; if (va == null) return 1; if (vb == null) return -1; return (typeof va === 'string' ? va.localeCompare(vb, 'zh') : va - vb) * listState.dir; });
    tbody.innerHTML = rows.map((c, k) => `<tr data-cv-open="${c.adcode}"><td class="n">${k + 1}</td><td class="nm"><b>${esc(c.name)}</b>${c.specialty ? `<small>${esc(c.specialty.title)}</small>` : ''}</td><td>${esc(c.provName)}</td><td>${c.tierName ? esc(c.tierName.replace('城市', '')) : '<span class="muted">—</span>'}</td>
      <td class="n">${c.pop?.value != null ? num(c.pop.value / 1e4, 0) : '—'}</td><td class="n">${c.gdp?.value != null ? gdpCell(c.gdp) : '—'}</td>
      ${YIELDS.filter(([k]) => noFaith(k)).map(([k]) => `<td class="n">${fmtY(c.yields?.[k])}</td>`).join('')}<td class="n">${fmtY(yTotal(c))}</td><td class="n">${c.districts?.length || 0}</td><td class="n">${c.wonders?.length || ''}</td></tr>`).join('') || `<tr><td colspan="${cols.length}" class="muted">没有匹配的城市</td></tr>`;
  };
  render();
  thead.addEventListener('click', (e) => { const th = e.target.closest('th.sortable'); if (!th) return; const k = th.dataset.k; if (listState.sort === k) listState.dir *= -1; else { listState.sort = k; listState.dir = ['name', 'prov', 'tier'].includes(k) ? 1 : -1; } render(); });
  body.querySelectorAll('.cv-tbtn').forEach((b) => b.onclick = () => { listState.tier = b.dataset.tier; body.querySelectorAll('.cv-tbtn').forEach((x) => x.classList.toggle('on', x === b)); render(); });
  body.querySelector('.cv-q').addEventListener('input', (e) => { listState.q = e.target.value; render(); });
}
