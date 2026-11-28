// 🏛️ 治国沙盘（2025 → 2035）：基于真实 2025 基线的回合制文明推演引擎（sandbox.js）
//   · 明确标注为「沙盘推演模式（基于 2025 真实公开基线，不改变原始统计）」
//   · 4 大剧本：胡焕庸线之问（西部崛起）/ 双碳与智造（工业转型）/ 天下粮仓（粮食安全）/ 自由治国（全国 31 省或任选一省）
//   · 3 大策略核心：政体政策卡槽（3 槽）+ 地图六边形亲手落子工程（受真实地形/气候/河流/资源约束）+ 真实灾害与国策抉择事件
//   · 实时地图联动：管辖域高亮、沙盘热力着色（GDP 增幅 / 空气改善 / 综合繁荣）、工程徽章、事件波纹
import { fmt } from './scales.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const NOSTATS = new Set([710000, 810000, 820000]);

// ---------- 剧本 ----------
const SCENARIOS = [
  {
    id: 'west', name: '胡焕庸线之问', tag: '西部崛起 · 10 省区', icon: '🏔️',
    provs: [500000, 510000, 520000, 530000, 540000, 610000, 620000, 630000, 640000, 650000],
    brief: '主政西北与西南十省区。面对高海拔、干旱与地形阻隔，巧用风光水绿电、东数西算与高铁补网，十年实现科创与繁荣双跃升。',
    budget0: 68,
    goals: [
      { label: '科技产出增幅 ≥ +42%', check: (s) => s.delta.sci >= 42 },
      { label: '区域 GDP 增幅 ≥ +45%', check: (s) => s.delta.gdp >= 45 },
      { label: '平均 PM2.5 ≤ 24 μg/m³', check: (s) => s.cur.pm25 <= 24 },
    ],
  },
  {
    id: 'carbon', name: '双碳与智造', tag: '工业重镇转型 · 9 省市', icon: '⚡',
    provs: [130000, 140000, 150000, 310000, 320000, 330000, 340000, 370000, 410000],
    brief: '主政能源与制造核心板块。既要稳住生产力与经济引擎，又要在十年内显著压低 PM2.5、推动向高端科创智造跃迁。',
    budget0: 76,
    goals: [
      { label: 'PM2.5 较基线下降 ≥ 24%', check: (s) => s.delta.pm25 <= -24 },
      { label: '科技产出增幅 ≥ +48%', check: (s) => s.delta.sci >= 48 },
      { label: '生产力增幅 ≥ +25%', check: (s) => s.delta.prod >= 25 },
    ],
  },
  {
    id: 'grain', name: '天下粮仓', tag: '粮安与民生 · 9 省', icon: '🌾',
    provs: [210000, 220000, 230000, 340000, 360000, 370000, 410000, 420000, 430000],
    brief: '守护东北黑土、黄淮海与长江中游主产区。直面汛期洪涝、旱情与部分地区老龄化压力，兼顾粮食安全、宜居度与居民增收。',
    budget0: 66,
    goals: [
      { label: '食物产出增幅 ≥ +26%', check: (s) => s.delta.food >= 26 },
      { label: '综合宜居度 ≥ 74', check: (s) => s.cur.amenity >= 74 },
      { label: '区域 GDP 增幅 ≥ +35%', check: (s) => s.delta.gdp >= 35 },
    ],
  },
  {
    id: 'free', name: '自由治国', tag: '执掌全国 31 省 / 任选一省', icon: '🐉',
    provs: null, // 动态选择：全部 31 省或单个省份
    brief: '自由执掌中华 31 省，或任选你最关心的单个省份，从 2025 真实基线启程，平衡六大产出、蓝天生态与民生福祉，冲刺黄金时代。',
    budget0: 80,
    goals: [
      { label: 'GDP 增幅 ≥ +42%', check: (s) => s.delta.gdp >= 42 },
      { label: '科技与文化均增长 ≥ +35%', check: (s) => s.delta.sci >= 35 && s.delta.cul >= 35 },
      { label: '综合宜居度 ≥ 75 且 PM2.5 下降', check: (s) => s.cur.amenity >= 75 && s.delta.pm25 < -5 },
    ],
  },
];

// ---------- 政体政策卡（每回合装配 3 张） ----------
const POLICIES = [
  { id: 'rd', icon: '🔬', name: '科创研发加计', cost: 18, tag: '科技 ++ · 宜居 +', desc: '全额支持研发与高校协同：科技 +8.5%/年，金币 +2.5%/年，提升创新韧性。', eff: { sci: 0.085, gdp: 0.025, amen: 0.8 } },
  { id: 'green', icon: '⚡', name: '风光水绿电替代', cost: 20, tag: 'PM2.5 -- · 生产力 +', desc: '加速新能源并网与特高压外送：PM2.5 -5.2%/年，生产力 +3.2%/年，宜居 +2.2。', eff: { pm: -0.052, prod: 0.032, gdp: 0.015, amen: 2.2 } },
  { id: 'mfg', icon: '🏭', name: '先进制造集群', cost: 12, tag: '生产力 ++ · 金币 +', desc: '强化实体制造业投入：生产力 +7.5%/年，金币 +4.8%/年；但能耗略推高 PM2.5（+1.8%）。', eff: { prod: 0.075, gdp: 0.048, pm: 0.018 } },
  { id: 'farm', icon: '🌾', name: '高标准农田保供', cost: 12, tag: '食物 ++ · 抗灾 +', desc: '改造高产良田与灌排体系：食物 +7.2%/年，自然灾害农产损毁减半，防灾韧性 +4。', eff: { food: 0.072, res: 4, amen: 0.8 } },
  { id: 'hsr', icon: '🚄', name: '八纵八横补网', cost: 22, tag: '金币 ++ · 协同 +', desc: '打通区域高铁与多式联运：金币 +5.8%/年，科技/文化交流 +2.5%/年，带动人口净流入。', eff: { gdp: 0.058, sci: 0.025, cul: 0.025, amen: 1.2 } },
  { id: 'care', icon: '🏥', name: '医疗养老与人才', cost: 16, tag: '宜居 ++ · 抗老龄化', desc: '优质医疗与育幼养老下沉：宜居 +4.2/年，显著缓解老龄化对经济与财政的拖累。', eff: { amen: 4.2, gdp: 0.018, food: 0.012, ageBuf: 0.5 } },
  { id: 'culture', icon: '🎭', name: '文旅融合申遗', cost: 10, tag: '文化 ++ · 金币 +', desc: '活化历史名城、5A 景区与非遗：文化 +9.2%/年，服务业金币 +2.6%/年，宜居 +1.4。', eff: { cul: 0.092, gdp: 0.026, amen: 1.4 } },
  { id: 'eco', icon: '🌲', name: '蓝天与生态修复', cost: 15, tag: 'PM2.5 --- · 防灾 +', desc: '铁腕治污、退耕还林与流域治理：PM2.5 -6.8%/年，防灾韧性 +5，宜居 +2.4。', eff: { pm: -0.068, res: 5, amen: 2.4 } },
  { id: 'fiscal', icon: '🏦', name: '稳健财政增效', cost: 0, tag: '财政 +16/年', desc: '精简开支、盘活存量资产：每年额外回笼 16 点财政预算，略降基建扩张节奏。', eff: { budget: 16, gdp: 0.01 } },
];

// ---------- 地图亲手落子工程（受真实地理数据决定契合倍率） ----------
const PROJECTS = [
  {
    id: 'solar', icon: '☀️', name: '绿电基地', cost: 26, col: '#4fc2b0',
    hint: '适合沙漠、高原、大河高落差或沿海风口（地理契合最高 ×1.6）',
    fit(store, i) {
      const T = store.layers.terrain?.hex || {}, C = store.layers.civ?.hex || {};
      const elev = T.elevMean?.[i] || 0, rng = T.elevRange?.[i] || 0, dis = T.riverDis?.[i] || 0;
      if (dis >= 400 && rng >= 500) return { mult: 1.6, why: '大河高落差水电极佳' };
      if ((C.terrain?.[i] === 'desert' || elev >= 2200) && (T.slopeMean?.[i] || 0) < 10) return { mult: 1.55, why: '强日照大风沙戈荒极佳' };
      if (store.grid.coast?.[i]) return { mult: 1.4, why: '沿海海上风电走廊' };
      return { mult: 1.0, why: '常规新能源站' };
    },
    apply(p, mult) { p.prod *= 1 + 0.09 * mult; p.pm25 *= 1 - 0.07 * mult; p.amenity = clamp(p.amenity + 2.5 * mult, 10, 100); },
  },
  {
    id: 'lab', icon: '🧪', name: '国家实验室', cost: 32, col: '#58b4ec',
    hint: '适合科教强市、高校密集区或邻山静谧谷地（最高 ×1.6）',
    fit(store, i) {
      const C = store.layers.civ?.hex || {};
      if ((C.science?.[i] || 0) >= 25 || C.cityHex?.[i]) return { mult: 1.6, why: '科教重镇协同极佳' };
      if ((C.science?.[i] || 0) >= 4) return { mult: 1.35, why: '已有科研基础良好' };
      return { mult: 1.0, why: '新兴科创支点' };
    },
    apply(p, mult) { p.sci *= 1 + 0.14 * mult; p.gdp *= 1 + 0.05 * mult; },
  },
  {
    id: 'hub', icon: '🚄', name: '超级枢纽港', cost: 28, col: '#f2c94c',
    hint: '适合沿海良港、大河干流或城市群节点（最高 ×1.55）',
    fit(store, i) {
      const T = store.layers.terrain?.hex || {}, C = store.layers.civ?.hex || {};
      if (store.grid.coast?.[i] && (C.gold?.[i] || 0) >= 15) return { mult: 1.55, why: '沿海经济门户极佳' };
      if ((T.riverDis?.[i] || 0) >= 400 || C.cityHex?.[i]) return { mult: 1.38, why: '江河/中心城市枢纽' };
      return { mult: 1.0, why: '区域陆港节点' };
    },
    apply(p, mult) { p.gdp *= 1 + 0.09 * mult; p.prod *= 1 + 0.04 * mult; p.cul *= 1 + 0.04 * mult; },
  },
  {
    id: 'water', icon: '🌊', name: '智慧水利', cost: 24, col: '#60a6e8',
    hint: '适合大河流域、洪涝易发区或高耕地主产区（最高 ×1.6）',
    fit(store, i) {
      const T = store.layers.terrain?.hex || {};
      if ((T.river?.[i] || (T.riverDis?.[i] || 0) > 100) && (T.lcCrop?.[i] || 0) >= 0.35) return { mult: 1.6, why: '临河良田灌排极佳' };
      if (T.river?.[i] || (T.lcCrop?.[i] || 0) >= 0.5) return { mult: 1.35, why: '水系/粮区契合良好' };
      return { mult: 1.0, why: '常规调水工程' };
    },
    apply(p, mult) { p.food *= 1 + 0.12 * mult; p.resilience = clamp(p.resilience + 14 * mult, 0, 100); p.amenity = clamp(p.amenity + 1.8 * mult, 10, 100); },
  },
  {
    id: 'forest', icon: '🌲', name: '生态林带', cost: 20, col: '#7ec46a',
    hint: '适合干旱沙尘前沿、高 PM2.5 廊道或坡地水土保持（最高 ×1.55）',
    fit(store, i) {
      const T = store.layers.terrain?.hex || {}, C = store.layers.civ?.hex || {};
      if (C.terrain?.[i] === 'desert' || (T.precip?.[i] || 800) < 420 || (T.slopeMean?.[i] || 0) >= 8) return { mult: 1.55, why: '防风固沙/水保极佳' };
      return { mult: 1.15, why: '城市绿肺生态屏障' };
    },
    apply(p, mult) { p.pm25 *= 1 - 0.09 * mult; p.amenity = clamp(p.amenity + 3.8 * mult, 10, 100); p.resilience = clamp(p.resilience + 8 * mult, 0, 100); },
  },
];

// ---------- 状态 ----------
let APP = null, STORE = null, MAP = null;
let root = null, isOpen = false;
let sim = null; // 当前对局状态
let buildMode = null; // 正在落子建造的 projectId
let mapLensMode = 'gdp'; // 'gdp' | 'pm25' | 'amenity' | 'off'
let savedLens = null, savedHighlight = null;
let eventPulse = null; // { hex, col, t0 }
let bestRecord = (() => { try { return JSON.parse(localStorage.getItem('chinaciv.sandbox.v1') || '{}'); } catch { return {}; } })();

const saveRecord = (scId, rank) => {
  const ord = { S: 4, A: 3, B: 2, C: 1 };
  if (!bestRecord[scId] || ord[rank] > ord[bestRecord[scId]]) {
    bestRecord[scId] = rank;
    try { localStorage.setItem('chinaciv.sandbox.v1', JSON.stringify(bestRecord)); } catch { /* */ }
  }
};

// ---------- 初始化省域真实基线 ----------
function buildBaseline(provList) {
  const civ = STORE.layers.civ;
  const haz = STORE.layers.hazards?.hex || null;
  const popH = STORE.layers.population?.hex || null;
  const livH = STORE.layers.livelihood?.hex || null;
  const provMap = new Map();
  const provSet = new Set(provList);

  // 逐省聚合真实格级均值（PM2.5、灾害风险、老龄化、宜居度）
  const agg = new Map();
  for (const ad of provList) agg.set(ad, { n: 0, pm: 0, pmN: 0, risk: 0, riskN: 0, quake: 0, typh: 0, flood: 0, drought: 0, age: 0, ageN: 0, amen: 0, amenN: 0, bestHex: -1, maxRiskHex: -1, maxRisk: -1 });

  const g = STORE.grid;
  for (let i = 0; i < g.count; i++) {
    const ci = g.county[i]; if (ci < 0) continue;
    const ad = STORE.counties[ci].prov;
    if (!provSet.has(ad)) continue;
    const a = agg.get(ad);
    a.n++;
    if (a.bestHex < 0 || (civ.hex.gold?.[i] || 0) > (civ.hex.gold?.[a.bestHex] || 0)) a.bestHex = i;
    if (haz) {
      if (haz.pm25_2021?.[i] != null) { a.pm += haz.pm25_2021[i]; a.pmN++; }
      if (haz.riskTotal?.[i] != null) {
        a.risk += haz.riskTotal[i]; a.riskN++;
        if (haz.riskTotal[i] > a.maxRisk) { a.maxRisk = haz.riskTotal[i]; a.maxRiskHex = i; }
      }
      if (haz.riskQuake?.[i] != null) a.quake = Math.max(a.quake, haz.riskQuake[i]);
      if (haz.riskTyphoon?.[i] != null) a.typh = Math.max(a.typh, haz.riskTyphoon[i]);
      if (haz.riskFlood?.[i] != null) a.flood = Math.max(a.flood, haz.riskFlood[i]);
      if (haz.riskDrought?.[i] != null) a.drought = Math.max(a.drought, haz.riskDrought[i]);
    }
    if (popH?.share65p?.[i] != null) { a.age += popH.share65p[i]; a.ageN++; }
    if (livH?.amenityIndex?.[i] != null) { a.amen += livH.amenityIndex[i]; a.amenN++; }
  }

  for (const p of civ.provinces || []) {
    if (!provSet.has(p.adcode) || NOSTATS.has(p.adcode)) continue;
    const a = agg.get(p.adcode);
    const pm0 = a.pmN ? a.pm / a.pmN : 32;
    const risk0 = a.riskN ? a.risk / a.riskN : 0.3;
    const age0 = a.ageN ? a.age / a.ageN : 14.5;
    // 将真实宜居指标标准化到 45..82 基线区间
    const amen0 = a.amenN ? clamp(42 + (a.amen / a.amenN) * 38, 42, 82) : clamp(74 - pm0 * 0.42, 46, 78);
    const base = {
      adcode: p.adcode,
      name: p.name.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区)$/, ''),
      fullName: p.name,
      gdp0: p.gdp?.value || 5000,
      pop0: p.pop?.value || 1e7,
      food0: p.yields?.food || 1000,
      prod0: p.yields?.production || 1000,
      sci0: p.yields?.science || 1000,
      cul0: p.yields?.culture || 1000,
      pm0, amen0, risk0, age0,
      hazards: { quake: a.quake, typh: a.typh, flood: a.flood, drought: a.drought },
      bestHex: a.bestHex,
      maxRiskHex: a.maxRiskHex >= 0 ? a.maxRiskHex : a.bestHex,
    };
    provMap.set(p.adcode, {
      ...base,
      gdp: base.gdp0, food: base.food0, prod: base.prod0, sci: base.sci0, cul: base.cul0,
      pm25: base.pm0, amenity: base.amen0, resilience: 25,
    });
  }
  return provMap;
}

function summarize(provs) {
  let gdp0 = 0, gdp = 0, food0 = 0, food = 0, prod0 = 0, prod = 0, sci0 = 0, sci = 0, cul0 = 0, cul = 0;
  let pm0W = 0, pmW = 0, amen0W = 0, amenW = 0, popSum = 0;
  for (const p of provs.values()) {
    const w = p.pop0 || 1;
    gdp0 += p.gdp0; gdp += p.gdp;
    food0 += p.food0; food += p.food;
    prod0 += p.prod0; prod += p.prod;
    sci0 += p.sci0; sci += p.sci;
    cul0 += p.cul0; cul += p.cul;
    pm0W += p.pm0 * w; pmW += p.pm25 * w;
    amen0W += p.amen0 * w; amenW += p.amenity * w;
    popSum += w;
  }
  const pctChg = (a, b) => (a > 0 ? ((b - a) / a) * 100 : 0);
  return {
    base: { gdp: gdp0, food: food0, prod: prod0, sci: sci0, cul: cul0, pm25: pm0W / (popSum || 1), amenity: amen0W / (popSum || 1) },
    cur: { gdp, food, prod, sci, cul, pm25: pmW / (popSum || 1), amenity: amenW / (popSum || 1) },
    delta: {
      gdp: pctChg(gdp0, gdp), food: pctChg(food0, food), prod: pctChg(prod0, prod),
      sci: pctChg(sci0, sci), cul: pctChg(cul0, cul), pm25: pctChg(pm0W, pmW),
      amenity: (amenW - amen0W) / (popSum || 1),
    },
  };
}

// ---------- 开始剧本 ----------
async function startScenario(scId, singleProvAd = null) {
  const sc = SCENARIOS.find((x) => x.id === scId) || SCENARIOS[0];
  // 懒加载 hazards / population / livelihood 以获取真实灾害与 PM2.5 基线
  renderLoading('正在载入 2025 真实气候、灾害与人口基线…');
  await Promise.all(['hazards', 'population', 'livelihood'].filter((id) => STORE.has(id) && !STORE.layers[id]).map((id) => STORE.layer(id).catch(() => {})));

  let provsList;
  if (sc.provs) provsList = sc.provs;
  else if (singleProvAd) provsList = [+singleProvAd];
  else provsList = (STORE.layers.civ?.provinces || []).filter((p) => !NOSTATS.has(p.adcode)).map((p) => p.adcode);

  const provs = buildBaseline(provsList);
  const territoryHexes = [];
  const pSet = new Set(provs.keys());
  for (let i = 0; i < STORE.grid.count; i++) {
    const ci = STORE.grid.county[i];
    if (ci >= 0 && pSet.has(STORE.counties[ci].prov)) territoryHexes.push(i);
  }

  sim = {
    sc,
    singleProvAd,
    turn: 0,
    maxTurns: 10,
    year: 2025,
    budget: sc.budget0,
    policies: new Set(['rd', 'green', 'farm']),
    provs,
    territorySet: new Set(territoryHexes),
    projects: [], // [{id, icon, name, col, hex, provAd, mult, why, year}]
    history: [],  // 每回合快照
    log: [{ year: 2025, text: `就任「${sc.name}${singleProvAd ? ' · ' + provs.get(+singleProvAd)?.fullName : ''}」，以 2025 年真实公开数据为起跑线，开启十年大计。` }],
    pendingEvent: null,
    done: false,
  };
  sim.history.push({ year: 2025, ...summarize(sim.provs).cur });
  buildMode = null;

  applySandboxMap();
  APP.flyTo?.({ hexes: territoryHexes, padRight: window.innerWidth > 720 ? 430 : 0, ms: 750 });
  renderSim();
}

// ---------- 生成真实地理驱动的回合事件 ----------
function rollEvent() {
  const ps = [...sim.provs.values()];
  // 优先根据管辖省份真实最高灾害风险抽取地域事件
  const roll = Math.random();
  if (roll < 0.52) {
    // 找台风/洪水/干旱/地震最显著的省
    const cands = [];
    for (const p of ps) {
      if (p.hazards.typh >= 0.45) cands.push({ type: 'typhoon', p, w: p.hazards.typh });
      if (p.hazards.flood >= 0.45) cands.push({ type: 'flood', p, w: p.hazards.flood });
      if (p.hazards.drought >= 0.45) cands.push({ type: 'drought', p, w: p.hazards.drought });
      if (p.hazards.quake >= 0.55) cands.push({ type: 'quake', p, w: p.hazards.quake * 0.7 });
    }
    if (cands.length) {
      const pick = cands[Math.floor(Math.random() * cands.length)];
      const p = pick.p;
      const damp = 1 - Math.min(0.65, p.resilience / 130);
      if (pick.type === 'typhoon') {
        return {
          title: `🌀 超强台风逼近 ${p.name}`, hex: p.maxRiskHex, col: '#f5a443',
          text: `基于历史台风路径高发区：强台风正面登陆 ${p.name} 沿海。当前防灾韧性可自动减损 ${Math.round((1 - damp) * 100)}%。`,
          choices: [
            { label: '拨付应急防台（-16 财政，保住产值与宜居）', run: () => { sim.budget -= 16; p.resilience = clamp(p.resilience + 6, 0, 100); return `投入 16 财政严密防台，${p.name}平安度汛且防灾韧性上升。`; } },
            { label: '常规应对（省财政，承受短期经济与设施波动）', run: () => { p.gdp *= 1 - 0.045 * damp; p.prod *= 1 - 0.04 * damp; p.amenity = clamp(p.amenity - 2 * damp, 10, 100); return `台风致 ${p.name} 产值短期回调 ${(4.5 * damp).toFixed(1)}%。`; } },
          ],
        };
      }
      if (pick.type === 'flood' || pick.type === 'drought') {
        const isF = pick.type === 'flood';
        return {
          title: isF ? `🌊 ${p.name} 流域遭遇强汛期` : `☀️ ${p.name} 出现持续旱情`, hex: p.maxRiskHex, col: isF ? '#4fa3e0' : '#e89648',
          text: `受当地真实水文气候风险触发：${p.name}面临${isF ? '百年一遇强降水洪涝' : '夏秋连旱'}威胁农业与供水。当前防灾韧性减损 ${Math.round((1 - damp) * 100)}%。`,
          choices: [
            { label: '启动抗灾调度与农田抢险（-14 财政，护粮增韧）', run: () => { sim.budget -= 14; p.resilience = clamp(p.resilience + 8, 0, 100); p.food *= 1 + 0.015; return `精准调度保住 ${p.name} 秋粮收成，防灾能力再升一档。`; } },
            { label: '依靠现有水利扛过（0 财政，粮食略损）', run: () => { p.food *= 1 - 0.07 * damp; p.amenity = clamp(p.amenity - 1.5 * damp, 10, 100); return `${p.name}依靠既有水利撑过${isF ? '洪峰' : '旱季'}，粮食减产 ${(7 * damp).toFixed(1)}%。`; } },
          ],
        };
      }
      return {
        title: `🌋 ${p.name} 地震带监测预警`, hex: p.maxRiskHex, col: '#e0604c',
        text: `${p.name}位于活跃地震带，地质监测提示须加固老旧设施与应急储备。`,
        choices: [
          { label: '实施抗震加固工程（-18 财政，防灾 +12、宜居 +2）', run: () => { sim.budget -= 18; p.resilience = clamp(p.resilience + 12, 0, 100); p.amenity = clamp(p.amenity + 2, 10, 100); return `${p.name}完成重点工程抗震加固，民众安全感显著增强。`; } },
          { label: '仅作应急演练（-4 财政）', run: () => { sim.budget -= 4; p.resilience = clamp(p.resilience + 3, 0, 100); return `${p.name}开展了全区应急演练。`; } },
        ],
      };
    }
  }
  // 宏观国策机遇事件
  const macro = [
    {
      title: '🤖 新质生产力与算力浪潮', col: '#58b4ec',
      text: '大模型、工业机器人与全国一体化算力网迎来爆发窗口，是否加码布局？',
      choices: [
        { label: '设立算力与硬科技专项（-20 财政，全区科技 +9%、GDP +3%）', run: () => { sim.budget -= 20; for (const p of ps) { p.sci *= 1.09; p.gdp *= 1.03; } return '硬科技专项引爆创新潮，全区科技跃升 +9%！'; } },
        { label: '聚焦传统产业数字化改造（-10 财政，生产力 +5%、文化 +3%）', run: () => { sim.budget -= 10; for (const p of ps) { p.prod *= 1.05; p.cul *= 1.03; } return '稳步推进数实融合，制造业效率与产能同步抬升。'; } },
      ],
    },
    {
      title: '🌿 全球绿色碳关税与清洁能源红利', col: '#7ec46a',
      text: '国际市场对低碳供应链提出更高要求。清洁度越高的地区越能抢占出口订单。',
      choices: [
        { label: '全面推行绿电认证（空气优质省 GDP +5%，高污染省略承压）', run: () => { let good = 0; for (const p of ps) { if (p.pm25 <= 28) { p.gdp *= 1.05; good++; } else { p.pm25 *= 0.94; p.prod *= 0.985; } } return `绿电认证落地，${good} 个空气优良省抢占外贸红利，其余省份加速减排。`; } },
        { label: '发放转型缓冲补贴（-14 财政，全区平稳过渡且 PM2.5 -4%）', run: () => { sim.budget -= 14; for (const p of ps) { p.pm25 *= 0.96; p.gdp *= 1.02; } return '转型补贴护航产业链平稳升级，蓝天指标同步改善。'; } },
      ],
    },
    {
      title: '🏮 国家文化公园与文旅破圈', col: '#c48ae0',
      text: '博物馆热与非遗国潮席卷全国，多地迎来现象级文旅消费热潮。',
      choices: [
        { label: '打造世界级文旅廊道（-14 财政，文化 +11%、宜居 +2.2）', run: () => { sim.budget -= 14; for (const p of ps) { p.cul *= 1.11; p.amenity = clamp(p.amenity + 2.2, 10, 100); } return '文旅出圈带动消费与城市美誉度双爆发！'; } },
        { label: '鼓励市场自发培育（+10 财政，文化 +4%）', run: () => { sim.budget += 10; for (const p of ps) p.cul *= 1.04; return '民间文旅活力释放，财政同时收获税源增收。'; } },
      ],
    },
  ];
  const m = macro[sim.turn % macro.length];
  return { ...m, hex: ps[0]?.bestHex ?? -1 };
}

// ---------- 推进 1 回合（1 年） ----------
function stepTurn() {
  if (!sim || sim.done || sim.pendingEvent) return;
  sim.turn++;
  sim.year = 2025 + sim.turn;

  // 统计激活政策效应与成本
  let totalCost = 0, bonusBudget = 0, ageBuf = 0;
  const eff = { gdp: 0.024, food: 0.012, prod: 0.018, sci: 0.025, cul: 0.02, pm: -0.008, amen: 0.4, res: 1 };
  for (const pid of sim.policies) {
    const pol = POLICIES.find((x) => x.id === pid); if (!pol) continue;
    totalCost += pol.cost;
    for (const [k, v] of Object.entries(pol.eff)) {
      if (k === 'budget') bonusBudget += v;
      else if (k === 'ageBuf') ageBuf += v;
      else eff[k] = (eff[k] || 0) + v;
    }
  }

  // 每回合基础财政入账（随当前 GDP 增长弹性扩张）
  const snap0 = summarize(sim.provs);
  const rev = Math.round(44 * (1 + Math.max(-0.2, snap0.delta.gdp / 160)) + bonusBudget);
  const deficit = sim.budget + rev - totalCost < 0;
  sim.budget = clamp(sim.budget + rev - totalCost, -40, 260);

  // 逐省耦合推演
  for (const p of sim.provs.values()) {
    // 真实老龄化阻力（65+ 占比超过 14% 越多，自然增速承压越重，靠科创与医疗人才卡对冲）
    const ageDrag = Math.max(0, (p.age0 - 13) * 0.0014) * (1 - ageBuf);
    // 空气污染与宜居度反馈（PM2.5 > 38 拖累宜居与人才流入）
    const pmPenalty = p.pm25 > 38 ? (p.pm25 - 38) * 0.06 : p.pm25 < 22 ? -0.9 : 0;
    // 科技溢出驱动次年 GDP 与生产力
    const sciSpill = clamp((p.sci / p.sci0 - 1) * 0.025, 0, 0.025);
    const deficitDrag = deficit ? -0.018 : 0;

    p.gdp *= 1 + clamp(eff.gdp + sciSpill - ageDrag + deficitDrag, -0.04, 0.14);
    p.prod *= 1 + clamp(eff.prod + sciSpill * 0.6 - ageDrag * 0.6, -0.04, 0.14);
    p.food *= 1 + clamp(eff.food, -0.03, 0.13);
    p.sci *= 1 + clamp(eff.sci + (p.amenity >= 72 ? 0.012 : 0), -0.02, 0.16);
    p.cul *= 1 + clamp(eff.cul + (p.amenity >= 70 ? 0.01 : 0), -0.02, 0.16);
    p.pm25 = clamp(p.pm25 * (1 + eff.pm), 7, 95);
    p.amenity = clamp(p.amenity + eff.amen - pmPenalty - (deficit ? 1.5 : 0), 12, 99);
    p.resilience = clamp(p.resilience + eff.res, 0, 100);
  }

  const snap = summarize(sim.provs);
  sim.history.push({ year: sim.year, ...snap.cur });
  sim.log.unshift({ year: sim.year, text: `年度结算：财政入账 +${rev}、政策支出 -${totalCost}；GDP 累计 ${snap.delta.gdp >= 0 ? '+' : ''}${snap.delta.gdp.toFixed(1)}%，PM2.5 ${snap.cur.pm25.toFixed(1)} μg/m³。${deficit ? '（⚠ 财政赤字警示）' : ''}` });

  if (sim.turn >= sim.maxTurns) {
    sim.done = true;
    const passed = sim.sc.goals.filter((g) => g.check(snap)).length;
    const rank = passed === 3 && sim.budget >= 0 ? 'S' : passed >= 2 ? 'A' : passed === 1 ? 'B' : 'C';
    sim.finalRank = rank;
    sim.passedGoals = passed;
    saveRecord(sim.sc.id, rank);
    APP.atlas?.recordSandbox?.(sim.sc.id, rank);
  } else if (sim.turn % 2 === 1) {
    sim.pendingEvent = rollEvent();
    if (sim.pendingEvent?.hex >= 0) {
      eventPulse = { hex: sim.pendingEvent.hex, col: sim.pendingEvent.col, t0: performance.now() };
      MAP.requestFrame();
    }
  }

  applySandboxMap();
  renderSim();
}

// ---------- 地图亲手落子 ----------
function placeProject(hex) {
  if (!sim || !buildMode || sim.done) return false;
  if (!sim.territorySet.has(hex)) {
    toast('请在本剧本管辖的领土范围内选格建设！');
    return true;
  }
  const proj = PROJECTS.find((x) => x.id === buildMode); if (!proj) return false;
  if (sim.budget < proj.cost) { toast(`财政预算不足（需要 ${proj.cost}，当前 ${sim.budget}）`); buildMode = null; renderSim(); return true; }
  const c = STORE.countyOfHex(hex);
  const p = c ? sim.provs.get(c.prov) : null;
  if (!p) return true;
  const fit = proj.fit(STORE, hex);
  sim.budget -= proj.cost;
  proj.apply(p, fit.mult);
  sim.projects.push({ id: proj.id, icon: proj.icon, name: proj.name, col: proj.col, hex, provAd: p.adcode, mult: fit.mult, why: fit.why, year: sim.year, county: c.name });
  sim.log.unshift({ year: sim.year, text: `在 ${p.name}·${c.name} 建成「${proj.icon} ${proj.name}」（地理契合 ×${fit.mult.toFixed(2)}：${fit.why}）。` });
  eventPulse = { hex, col: proj.col, t0: performance.now() };
  buildMode = null;
  applySandboxMap();
  renderSim();
  return true;
}

// ---------- 沙盘地图着色与工程徽章叠加 ----------
function applySandboxMap() {
  if (!sim || !isOpen) return;
  if (mapLensMode === 'off') {
    MAP.highlight = sim.territorySet;
    MAP.redraw();
    return;
  }
  const g = STORE.grid, CL = APP.mods.civlenses || {};
  const provColorVal = new Map();
  for (const p of sim.provs.values()) {
    let col;
    if (mapLensMode === 'gdp') {
      const chg = ((p.gdp - p.gdp0) / p.gdp0) * 100;
      col = chg >= 48 ? '#f7dc8f' : chg >= 34 ? '#e0ab3c' : chg >= 20 ? '#b0801f' : chg >= 8 ? '#7a5a1c' : '#4a3a1a';
    } else if (mapLensMode === 'pm25') {
      const chg = ((p.pm25 - p.pm0) / p.pm0) * 100;
      col = chg <= -24 ? '#2d8f58' : chg <= -12 ? '#59b272' : chg <= -2 ? '#8ec87c' : chg <= 6 ? '#c8b45c' : '#c95c3c';
    } else {
      const am = p.amenity;
      col = am >= 82 ? '#58c8a0' : am >= 72 ? '#4ca0c8' : am >= 62 ? '#6078a8' : am >= 52 ? '#8c6a4a' : '#7a3f3a';
    }
    provColorVal.set(p.adcode, col);
  }
  const L = {
    id: `sandbox:${mapLensMode}`,
    group: '沙盘',
    label: mapLensMode === 'gdp' ? '沙盘 · GDP 累计增幅' : mapLensMode === 'pm25' ? '沙盘 · 空气质量变化' : '沙盘 · 综合宜居度',
    desc: `治国沙盘（${sim.year} 年推演状态，非真实统计）`,
    layers: [],
    available: () => true,
    compute() {
      const legItems = mapLensMode === 'gdp'
        ? [['#f7dc8f', '≥ +48%'], ['#e0ab3c', '+34–48%'], ['#b0801f', '+20–34%'], ['#7a5a1c', '+8–20%'], ['#4a3a1a', '< +8%']]
        : mapLensMode === 'pm25'
          ? [['#2d8f58', 'PM2.5 降 ≥24%'], ['#59b272', '降 12–24%'], ['#8ec87c', '降 2–12%'], ['#c8b45c', '持平'], ['#c95c3c', '上升']]
          : [['#58c8a0', '宜居 ≥82'], ['#4ca0c8', '72–82'], ['#6078a8', '62–72'], ['#8c6a4a', '52–62'], ['#7a3f3a', '<52']];
      return {
        color: (i) => {
          const out = CL.outsideFill?.(i); if (out) return out;
          const ci = g.county[i]; if (ci < 0) return '#2a2f36';
          const ad = STORE.counties[ci].prov;
          return provColorVal.get(ad) || '#1a2330';
        },
        legend: { type: 'cats', items: legItems },
        tooltip: (i) => {
          const ci = g.county[i]; if (ci < 0) return '';
          const p = sim.provs.get(STORE.counties[ci].prov);
          if (!p) return '<span class="muted">非本剧本管辖区域</span>';
          const gd = ((p.gdp - p.gdp0) / p.gdp0 * 100).toFixed(1);
          const pd = ((p.pm25 - p.pm0) / p.pm0 * 100).toFixed(1);
          return `<b>${esc(p.name)}（${sim.year} 沙盘推演）</b><div class="tt-sub">GDP ${gd >= 0 ? '+' : ''}${gd}% · PM2.5 ${p.pm25.toFixed(1)} (${pd}%) · 宜居 ${p.amenity.toFixed(0)}</div>`;
        },
      };
    },
  };
  APP.setLens(L);
  MAP.highlight = sim.territorySet;
  MAP.redraw();
}

function drawSandboxOverlay(ctx, map) {
  if (!isOpen || !sim) return;
  const k = map.k, ox = map.ox, oy = map.oy, R = map.s * k;
  ctx.save();
  // 绘制已落子工程徽章
  for (const pr of sim.projects) {
    const sx = (map.cx[pr.hex] - ox) * k, sy = (map.cy[pr.hex] - oy) * k;
    if (sx < -40 || sy < -40 || sx > map.W + 40 || sy > map.H + 40) continue;
    const r = clamp(R * 0.72, 11, 20);
    ctx.beginPath();
    for (let c = 0; c < 6; c++) { const a = (Math.PI / 180) * (60 * c - 90); const px = sx + Math.cos(a) * r, py = sy + Math.sin(a) * r; c ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }
    ctx.closePath();
    ctx.fillStyle = pr.col; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff5cc'; ctx.stroke();
    ctx.font = `${Math.round(r * 1.05)}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff';
    ctx.fillText(pr.icon, sx, sy + 0.5);
    if (R >= 7) {
      ctx.font = '700 10px "Noto Serif SC", serif';
      const txt = `${pr.name} ×${pr.mult.toFixed(1)}`;
      const w = ctx.measureText(txt).width + 8;
      ctx.fillStyle = 'rgba(10,16,24,0.9)'; ctx.strokeStyle = 'rgba(236,208,142,0.8)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(sx - w / 2, sy + r + 2, w, 15, 3) : ctx.rect(sx - w / 2, sy + r + 2, w, 15); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#f6dc96'; ctx.fillText(txt, sx, sy + r + 10);
    }
  }
  // 落子提示环（建造模式下跟随悬停格）
  if (buildMode && map.hover >= 0) {
    const ok = sim.territorySet.has(map.hover);
    const sx = (map.cx[map.hover] - ox) * k, sy = (map.cy[map.hover] - oy) * k;
    ctx.beginPath(); map.hexPath(ctx, map.hover, 1.04);
    ctx.fillStyle = ok ? 'rgba(126, 214, 132, 0.25)' : 'rgba(224, 96, 76, 0.25)'; ctx.fill();
    ctx.strokeStyle = ok ? '#8ef096' : '#ff8a78'; ctx.lineWidth = 2.4; ctx.stroke();
    if (ok) {
      const proj = PROJECTS.find((x) => x.id === buildMode);
      const fit = proj?.fit(STORE, map.hover);
      if (fit) {
        const txt = `${proj.icon} 契合 ×${fit.mult.toFixed(2)} · ${fit.why}`;
        ctx.font = '600 11.5px "Noto Serif SC", serif';
        const w = ctx.measureText(txt).width + 14;
        ctx.fillStyle = 'rgba(12,20,30,0.94)'; ctx.strokeStyle = '#8ef096'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(sx - w / 2, sy - R - 26, w, 20, 4) : ctx.rect(sx - w / 2, sy - R - 26, w, 20); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#e8ffd8'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, sx, sy - R - 16);
      }
    }
  }
  // 事件/落子脉冲波纹
  if (eventPulse && eventPulse.hex >= 0) {
    const dt = (performance.now() - eventPulse.t0) / 1000;
    if (dt < 3.6) {
      const sx = (map.cx[eventPulse.hex] - ox) * k, sy = (map.cy[eventPulse.hex] - oy) * k;
      const t = (dt * 0.9) % 1;
      ctx.beginPath(); ctx.arc(sx, sy, 10 + t * 44, 0, Math.PI * 2);
      ctx.strokeStyle = eventPulse.col || '#f2c94c'; ctx.globalAlpha = (1 - t) * 0.85; ctx.lineWidth = 2.5; ctx.stroke();
      map.requestFrame();
    } else eventPulse = null;
  }
  ctx.restore();
}

// ---------- UI 渲染 ----------
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.className = 'show'; clearTimeout(t._h); t._h = setTimeout(() => (t.className = ''), 2400);
}

function buildShell() {
  root = document.createElement('aside');
  root.id = 'sandbox'; root.className = 'panel hidden';
  root.setAttribute('aria-label', '治国沙盘');
  root.innerHTML = `<header class="sb-head">
      <div class="sb-title">🏛️ 治国沙盘 <small>2025 → 2035 推演</small></div>
      <button type="button" class="sb-back hidden" title="返回剧本选择">换剧本</button>
      <button type="button" class="icon-btn sb-close" aria-label="退出治国沙盘">✕</button>
    </header>
    <div class="sb-body"></div>`;
  document.getElementById('stage').appendChild(root);
  root.addEventListener('click', onClick);
}

function renderLoading(msg) {
  if (!root) return;
  $('.sb-body', root).innerHTML = `<div class="sb-loading">${esc(msg)}</div>`;
}

function renderPicker() {
  $('.sb-back', root).classList.add('hidden');
  const provOpts = (STORE.layers.civ?.provinces || []).filter((p) => !NOSTATS.has(p.adcode)).sort((a, b) => a.adcode - b.adcode)
    .map((p) => `<option value="${p.adcode}">${esc(p.name)}</option>`).join('');
  $('.sb-body', root).innerHTML = `
    <div class="sb-banner">基于 <b>2025 真实公开基线</b> 的十年策略推演（沙盘推演模式，不修改原始数据）。装配政体政策卡、在六边形地图上亲手落子国家工程、应对真实地理灾害，冲刺盛世黄金时代。</div>
    <div class="sb-cards">
      ${SCENARIOS.map((sc) => `
        <article class="sb-sc" data-sc="${sc.id}">
          <div class="sb-sc-top"><span class="sb-sc-ic">${sc.icon}</span><div><b>${esc(sc.name)}</b><small>${esc(sc.tag)}</small></div>${bestRecord[sc.id] ? `<span class="sb-rank r-${bestRecord[sc.id]}">${bestRecord[sc.id]}</span>` : ''}</div>
          <p>${esc(sc.brief)}</p>
          <ul class="sb-goals">${sc.goals.map((g) => `<li>◆ ${esc(g.label)}</li>`).join('')}</ul>
          ${sc.id === 'free' ? `<div class="sb-free-row"><select class="sb-prov-sel" aria-label="选择主政省份"><option value="">执掌全国（大陆 31 省）</option>${provOpts}</select><button type="button" class="btn sb-start" data-start="free">开局 ▶</button></div>`
            : `<button type="button" class="btn sb-start" data-start="${sc.id}">开启剧本 ▶</button>`}
        </article>`).join('')}
    </div>`;
}

function sparkSvg(hist) {
  if (!hist || hist.length < 2) return '';
  const W = 330, H = 56, P = 6;
  const g0 = hist[0].gdp || 1, s0 = hist[0].sci || 1;
  const gx = (k) => P + (k / Math.max(1, hist.length - 1)) * (W - 2 * P);
  const vals = hist.flatMap((h) => [h.gdp / g0, h.sci / s0]);
  const lo = Math.min(0.95, ...vals), hi = Math.max(1.15, ...vals);
  const gy = (v) => H - P - ((v - lo) / (hi - lo)) * (H - 2 * P);
  const line = (fn) => hist.map((h, k) => `${gx(k).toFixed(1)},${gy(fn(h)).toFixed(1)}`).join(' ');
  return `<svg class="sb-spark" viewBox="0 0 ${W} ${H}">
    <polyline fill="none" stroke="#f2c94c" stroke-width="2" points="${line((h) => h.gdp / g0)}"/>
    <polyline fill="none" stroke="#58b4ec" stroke-width="1.8" stroke-dasharray="4 2" points="${line((h) => h.sci / s0)}"/>
  </svg>`;
}

function renderSim() {
  if (!sim || !root) return;
  $('.sb-back', root).classList.remove('hidden');
  const snap = summarize(sim.provs);
  const policyCost = [...sim.policies].reduce((s, id) => s + (POLICIES.find((x) => x.id === id)?.cost || 0), 0);
  const dFmt = (v, inv = false) => {
    const good = inv ? v <= 0 : v >= 0;
    return `<em class="${good ? 'up' : 'dn'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</em>`;
  };

  let eventHtml = '';
  if (sim.pendingEvent) {
    const ev = sim.pendingEvent;
    eventHtml = `<div class="sb-event">
      <div class="sb-ev-t">${esc(ev.title)}</div>
      <p>${esc(ev.text)}</p>
      <div class="sb-ev-opts">${ev.choices.map((c, idx) => `<button type="button" class="sb-ev-btn" data-ev="${idx}">${esc(c.label)}</button>`).join('')}</div>
    </div>`;
  }

  let endHtml = '';
  if (sim.done) {
    const TITLE = { S: '盛世黄金时代', A: '兴盛之治', B: '稳健小康', C: '筚路蓝缕' };
    // 五大文明倾向分
    const vic = [
      ['🔬 科技胜利', clamp(Math.round(50 + snap.delta.sci), 10, 100), '#58b4ec'],
      ['💰 繁荣胜利', clamp(Math.round(50 + snap.delta.gdp), 10, 100), '#f2c94c'],
      ['🎭 文化胜利', clamp(Math.round(50 + snap.delta.cul), 10, 100), '#c48ae0'],
      ['🌿 生态宜居', clamp(Math.round(snap.cur.amenity - snap.delta.pm25 * 0.5), 10, 100), '#7ec46a'],
      ['🌾 粮安基石', clamp(Math.round(55 + snap.delta.food * 1.1), 10, 100), '#a8d864'],
    ];
    endHtml = `<div class="sb-end">
      <div class="sb-end-top"><span class="sb-rank lg r-${sim.finalRank}">${sim.finalRank}</span><div><b>2035 十年执政结案 · ${TITLE[sim.finalRank]}</b><small>达成 ${sim.passedGoals} / ${sim.sc.goals.length} 项剧本目标 · 建成 ${sim.projects.length} 座国家工程</small></div></div>
      <div class="sb-vic">${vic.map(([l, v, c]) => `<div class="sb-vr"><span>${l}</span><span class="bar"><i style="width:${v}%;background:${c}"></i></span><b>${v}</b></div>`).join('')}</div>
      <div class="sb-end-acts"><button type="button" class="btn" data-act="restart">再来一局 ↻</button><button type="button" class="btn" data-act="back">切换剧本</button></div>
    </div>`;
  }

  $('.sb-body', root).innerHTML = `
    <div class="sb-top">
      <div><b>${sim.sc.icon} ${esc(sim.sc.name)}</b><small>${sim.singleProvAd ? esc(sim.provs.get(+sim.singleProvAd)?.fullName) : `管辖 ${sim.provs.size} 省`}</small></div>
      <div class="sb-yr"><b>${sim.year}</b><small>第 ${sim.turn}/${sim.maxTurns} 年</small></div>
      <div class="sb-bud ${sim.budget < 0 ? 'bad' : ''}" title="当前财政预算（每回合自动入账，扣除政策与工程支出）">💰 <b>${sim.budget}</b><small>财政 · 年耗 ${policyCost}</small></div>
    </div>

    <div class="sb-kpis">
      <div><span>GDP</span><b>${fmt(snap.cur.gdp, '亿')}</b>${dFmt(snap.delta.gdp)}</div>
      <div><span>科技</span><b>${fmt(snap.cur.sci)}</b>${dFmt(snap.delta.sci)}</div>
      <div><span>生产力</span><b>${fmt(snap.cur.prod)}</b>${dFmt(snap.delta.prod)}</div>
      <div><span>食物</span><b>${fmt(snap.cur.food)}</b>${dFmt(snap.delta.food)}</div>
      <div><span>PM2.5</span><b>${snap.cur.pm25.toFixed(1)}</b>${dFmt(snap.delta.pm25, true)}</div>
      <div><span>宜居度</span><b>${snap.cur.amenity.toFixed(0)}</b><em class="${snap.delta.amenity >= 0 ? 'up' : 'dn'}">${snap.delta.amenity >= 0 ? '+' : ''}${snap.delta.amenity.toFixed(1)}</em></div>
    </div>

    <div class="sb-lens-row">
      <span>地图着色：</span>
      ${[['gdp', 'GDP 增幅'], ['pm25', '空气变化'], ['amenity', '宜居度'], ['off', '原地形']].map(([k, l]) => `<button type="button" class="${mapLensMode === k ? 'on' : ''}" data-ml="${k}">${l}</button>`).join('')}
    </div>

    ${endHtml}
    ${eventHtml}

    <div class="sb-sec"><span>🎯 剧本目标</span></div>
    <ul class="sb-goals live">${sim.sc.goals.map((g) => { const ok = g.check(snap); return `<li class="${ok ? 'ok' : ''}">${ok ? '✅' : '◇'} ${esc(g.label)}</li>`; }).join('')}</ul>

    ${!sim.done ? `
      <div class="sb-sec"><span>📜 政体政策槽</span><small>已选 ${sim.policies.size} / 3</small></div>
      <div class="sb-pols">${POLICIES.map((p) => {
        const on = sim.policies.has(p.id);
        return `<button type="button" class="sb-pol${on ? ' on' : ''}" data-pol="${p.id}" title="${esc(p.desc)}">
          <span class="ic">${p.icon}</span><span class="nm">${esc(p.name)}</span><small>${esc(p.tag)} · 💰${p.cost}</small>
        </button>`;
      }).join('')}</div>

      <div class="sb-sec"><span>🏗️ 地图落子工程</span><small>${buildMode ? '请在地图高亮区域点击一格建造' : '点选工程后在地图落子'}</small></div>
      <div class="sb-projs">${PROJECTS.map((pr) => `<button type="button" class="sb-proj${buildMode === pr.id ? ' on' : ''}" data-proj="${pr.id}" title="${esc(pr.hint)}" ${sim.budget < pr.cost ? 'disabled' : ''}>
        <span>${pr.icon} ${esc(pr.name)}</span><b>💰${pr.cost}</b>
      </button>`).join('')}</div>
      ${buildMode ? `<div class="sb-build-tip">✦ 建造模式已激活：移动鼠标查看任意格子的真实地理契合度，点击落子！<button type="button" data-act="cancelBuild">取消</button></div>` : ''}

      <button type="button" class="btn sb-next" data-act="step" ${sim.pendingEvent ? 'disabled' : ''}>${sim.pendingEvent ? '请先处理上方突发事件' : `▶ 推进至 ${sim.year + 1} 年（第 ${sim.turn + 1} 回合）`}</button>
    ` : ''}

    ${sim.history.length > 1 ? `<div class="sb-sec"><span>📈 趋势曲线</span><small><i style="color:#f2c94c">━ GDP</i> · <i style="color:#58b4ec">┅ 科技</i></small></div>${sparkSvg(sim.history)}` : ''}

    <div class="sb-sec"><span>🗞️ 治国编年史</span><small>${sim.projects.length} 座工程</small></div>
    <ul class="sb-log">${sim.log.slice(0, 8).map((x) => `<li><b>${x.year}</b> ${esc(x.text)}</li>`).join('')}</ul>`;
}

function onClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  if (b.classList.contains('sb-close')) { closeSandbox(); return; }
  if (b.classList.contains('sb-back') || b.dataset.act === 'back') { sim = null; buildMode = null; restoreMap(); renderPicker(); return; }
  if (b.dataset.start) {
    const ad = b.dataset.start === 'free' ? $('.sb-prov-sel', root)?.value || null : null;
    startScenario(b.dataset.start, ad);
    return;
  }
  if (!sim) return;
  if (b.dataset.ml) { mapLensMode = b.dataset.ml; applySandboxMap(); renderSim(); return; }
  if (b.dataset.pol) {
    const id = b.dataset.pol;
    if (sim.policies.has(id)) sim.policies.delete(id);
    else if (sim.policies.size < 3) sim.policies.add(id);
    else toast('政策槽最多同时装配 3 项，请先卸下一项');
    renderSim(); return;
  }
  if (b.dataset.proj) {
    buildMode = buildMode === b.dataset.proj ? null : b.dataset.proj;
    MAP.cv.style.cursor = buildMode ? 'crosshair' : '';
    renderSim(); MAP.requestFrame(); return;
  }
  if (b.dataset.act === 'cancelBuild') { buildMode = null; MAP.cv.style.cursor = ''; renderSim(); MAP.requestFrame(); return; }
  if (b.dataset.act === 'step') { stepTurn(); return; }
  if (b.dataset.act === 'restart') { startScenario(sim.sc.id, sim.singleProvAd); return; }
  if (b.dataset.ev != null && sim.pendingEvent) {
    const ch = sim.pendingEvent.choices[+b.dataset.ev];
    if (ch) {
      const msg = ch.run();
      sim.log.unshift({ year: sim.year, text: `${sim.pendingEvent.title}：${msg}` });
      sim.pendingEvent = null;
      applySandboxMap();
      renderSim();
    }
  }
}

function restoreMap() {
  MAP.cv.style.cursor = '';
  MAP.highlight = savedHighlight ?? null;
  if (savedLens) APP.setLens(savedLens);
  else MAP.redraw();
}

function openSandbox() {
  if (!root) buildShell();
  if (!isOpen) {
    savedLens = APP.state.lens;
    savedHighlight = MAP.highlight;
  }
  isOpen = true;
  root.classList.remove('hidden');
  document.body.classList.add('sb-open');
  APP.closePanel?.(); APP.closeProvince?.(); APP.closeCity?.({ restore: false }); APP.closeCorridor?.(); APP.closeGame?.();
  if (sim) { applySandboxMap(); renderSim(); } else renderPicker();
}

function closeSandbox() {
  if (!isOpen) return;
  isOpen = false; buildMode = null;
  root?.classList.add('hidden');
  document.body.classList.remove('sb-open');
  restoreMap();
}

export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  if (!STORE.has('civ')) return;
  if (!document.querySelector('link[data-mod="sandbox"]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/sandbox.css' + (app.assetVer || ''); l.dataset.mod = 'sandbox'; document.head.appendChild(l);
  }
  app.topButtons('沙盘', '治国沙盘（2025→2035）：基于真实基线的政策卡、地图落子工程与灾害推演', () => (isOpen ? closeSandbox() : openSandbox()), '🏛️');
  app.openSandbox = openSandbox;
  app.closeSandbox = closeSandbox;
  if (typeof app.addEscLayer === 'function') app.addEscLayer(30, () => isOpen, closeSandbox);

  MAP.staticOverlays.push({ mod: 'sandbox', draw: drawSandboxOverlay });

  // 落子建造模式拦截地图点击
  app.onHexClick.unshift((i) => {
    if (!isOpen || !sim || !buildMode) return false;
    return placeProject(i);
  });
}
