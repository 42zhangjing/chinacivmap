// 精选视角：文明 / 社会 / 经济 / 环境 四组约 20 个视角；自动生成的逐字段视角收进「更多…」下拉。
// 每个视角的图例都写明 数据年份 · 分辨率 · 来源；所有数值直接取自 data/layers 的字段。
import { makeScale, fmt, pct, mix, CAT_COLORS } from './scales.js';

// ---------- 共享常量（overlays.js 也会用） ----------
export const SEA = '#16324c', FOREIGN = '#23272b', NODATA = '#2a2f36';
// 台湾省、香港、澳门：暂无可比统计数据（中性浅色，与邻国雾色、普通无数据区分）
export const NOSTATS_FILL = '#aab4bf';
const NOSTATS_PROV = new Set([710000, 810000, 820000]);
export const TERRAIN = {
  grassland: ['草原', '#5f8f3a'], plains: ['平原', '#a39a4c'], desert: ['沙漠', '#d6c286'], tundra: ['冻土', '#7d8c78'],
  snow: ['雪地', '#e4eaee'], coast: ['海岸', '#2f6f9a'], ocean: ['海洋', '#1a3d5e'], lake: ['湖泊', '#3b7fb0'], foreign: ['邻国', '#2a2d31'],
};
export const RELIEF = { flat: '平坦', hills: '丘陵', mountains: '山脉' };
export const FEATURE = { none: '', forest: '森林', jungle: '雨林', marsh: '沼泽', floodplain: '冲积平原', oasis: '绿洲' };
const FEATURE_TINT = { forest: ['#2d5a27', 0.42], jungle: ['#1a4a22', 0.55], marsh: ['#4d7f73', 0.38], floodplain: ['#93a852', 0.32], oasis: ['#5f9a45', 0.5] };
export const RES_EMOJI = {
  coal: '🪨', oil: '🛢️', gas: '🔥', uranium: '☢️', iron: '🔩', aluminum: '🥫', rareEarth: '🧲', lithium: '🔋', tungsten: '💡', antimony: '⚗️',
  alloyMetals: '⚙️', rareMetals: '🧪', horses: '🐎', gold: '🪙', silver: '🥈', mercury: '🌡️', jade: '💎', marble: '🏛️', salt: '🧂', cotton: '🧶',
  tea: '🍵', sugar: '🍬', tobacco: '🍂', fruit: '🍎', banana: '🍌', copper: '🟠', leadZinc: '🔘', tin: '🔔', fertilizer: '🌱', industrialMinerals: '🔷',
  stone: '🧱', rice: '🍚', wheat: '🌾', maize: '🌽', soy: '🫘', potato: '🥔', rapeseed: '🌼', peanut: '🥜', cattle: '🐄', sheep: '🐑', pigs: '🐖', poultry: '🐔', fish: '🐟',
};
export const RES_CLASS = { strategic: ['战略资源', '#e0604c'], luxury: ['奢侈资源', '#b07cd8'], bonus: ['加成资源', '#7ec46a'] };
export const FUEL = {
  coal: ['煤电', '#a0a0a0'], gas: ['气电', '#f0a04b'], oil: ['油电', '#b5651d'], hydro: ['水电', '#4fa3e0'], nuclear: ['核电', '#c77dff'],
  wind: ['风电', '#7fe0c5'], solar: ['光伏/光热', '#ffd54a'], other: ['其他', '#9ccc65'],
};
export const YIELD = {
  food: ['食物', '🌾', 'greens'], production: ['生产力', '⚙️', 'earth'], gold: ['金币', '🪙', 'gold'],
  science: ['科技', '🧪', 'blues'], culture: ['文化', '🎭', 'purples'], faith: ['信仰', '🙏', 'teal'],
};
const KOPPEN = {
  Af: ['#0000fe', '热带雨林'], Am: ['#0077ff', '热带季风'], Aw: ['#46a9fa', '热带草原'], BWh: ['#fe0000', '热沙漠'], BWk: ['#fe9695', '冷沙漠'],
  BSh: ['#f5a301', '热草原'], BSk: ['#ffdb63', '冷草原'], Csa: ['#ffff00', '地中海·夏热'], Csb: ['#c6c700', '地中海·夏暖'],
  Cwa: ['#96ff96', '冬干温带·夏热'], Cwb: ['#63c764', '冬干温带·夏暖'], Cfa: ['#c6ff4e', '湿润温带·夏热'], Cfb: ['#66ff33', '湿润温带·夏暖'],
  Dsb: ['#c600c7', '夏干冷温带'], Dsc: ['#963295', '夏干亚寒带'], Dwa: ['#abb1ff', '冬干冷温带·夏热'], Dwb: ['#5a77db', '冬干冷温带·夏暖'],
  Dwc: ['#4c51b5', '冬干亚寒带'], Dfa: ['#00ffff', '湿润冷温带·夏热'], Dfb: ['#38c7ff', '湿润冷温带·夏暖'], Dfc: ['#007e7d', '湿润亚寒带'],
  ET: ['#b2b2b2', '苔原/高寒'], EF: ['#686868', '冰原'],
};

// ---------- 小工具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const memo = (fn) => { const m = new Map(); return (k) => { let v = m.get(k); if (v === undefined) { v = fn(k); m.set(k, v); } return v; }; };
let STORE = null, APP = null;
const isLand = (i) => STORE.grid.county[i] >= 0;
// 值为空时的填色：港澳台用中性浅色，其余用 NODATA
export function nd(i) { const ci = STORE.grid.county[i]; return ci >= 0 && NOSTATS_PROV.has(STORE.counties[ci].prov) ? NOSTATS_FILL : NODATA; }
export function outsideFill(i) {
  if (STORE.grid.county[i] >= 0) return null;
  const t = STORE.layers.civ?.hex?.terrain?.[i] ?? STORE.layers.terrain?.hex?.outside?.[i];
  return t === 'foreign' ? FOREIGN : SEA;
}
const hx = (layer, key) => STORE.layers[layer]?.hex?.[key];
const fdesc = (layer, key) => STORE.fieldMeta(layer, key)?.desc || '';
const flabel = (layer, key) => STORE.fieldMeta(layer, key)?.label || STORE.humanize(String(key).replace(/（.*$/, ''));

// 点要素按格索引（tooltip 用）
const pointIndex = memo((key) => {
  const [layer, kinds] = key.split('|'); const ks = kinds ? new Set(kinds.split(',')) : null;
  const m = new Map();
  for (const p of STORE.layers[layer]?.points || []) { if (ks && !ks.has(p.kind)) continue; if (p.hex == null) continue; let a = m.get(p.hex); if (!a) m.set(p.hex, (a = [])); a.push(p); }
  return m;
});
export function pointsIn(layer, kinds, i) { return pointIndex(layer + '|' + (kinds || []).join(','))?.get(i) || []; }

// 分辨率统计：统计陆地格上 *Res 字段的取值分布，图例如实写出
function resStats(layer, key, labels) {
  const v = hx(layer, key); if (!v) return '';
  const c = new Map(); let n = 0;
  for (let i = 0; i < v.length; i++) { if (!isLand(i) || v[i] == null) continue; c.set(v[i], (c.get(v[i]) || 0) + 1); n++; }
  return [...c.entries()].sort((a, b) => b[0] - a[0]).filter(([k]) => labels[k]).map(([k, x]) => `${labels[k]} ${pct(x / n, 0)}`).join('、');
}
function nullCount(vals) { let z = 0; for (let i = 0; i < vals.length; i++) if (isLand(i) && vals[i] == null) z++; return z; }

function metaHtml(m, extra = '') {
  const rows = [['年份', m.year], ['分辨率', m.res], ['数据', m.src], ['说明', m.note]].filter(([, v]) => v);
  return `${extra}<div class="lx-meta">${rows.map(([k, v]) => `<div><b>${k}</b>${v}</div>`).join('')}</div>`;
}
function subChips(L) {
  if (!L.subs) return '';
  return `<div class="lx-subs">${L.subs.map((s) => `<button data-sub="${s.key}" class="${s.key === L.sub ? 'on' : ''}">${s.label}</button>`).join('')}</div>`;
}
function catsHtml(items) { return `<div class="lx-cats">${items.map(([c, n]) => `<span><i style="background:${c}"></i>${n}</span>`).join('')}</div>`; }

// ---------- 数值视角工厂 ----------
// opt: {id, group, label, layer, field | value(i), palette, scale, domain, unit, desc, meta(L)→{year,res,src,note}, fmtV, tip(i), ov, layers, subs}
function scaleLens(opt) {
  const L = {
    id: opt.id, group: opt.group, label: opt.label, desc: opt.desc, layers: opt.layers || [opt.layer], curated: true,
    subs: opt.subs, sub: opt.subs?.[0]?.key, default: opt.default,
    available: () => (opt.layers || [opt.layer]).every((id) => STORE.has(id)),
    compute(store) {
      const o = this.subs ? { ...opt, ...this.subs.find((s) => s.key === this.sub) } : opt;
      if (o.compute) return o.compute.call(this, store, o);
      const N = store.grid.count;
      let vals;
      if (o.value) { vals = new Array(N); for (let i = 0; i < N; i++) vals[i] = isLand(i) ? o.value(i) : null; }
      else { const raw = hx(o.layer, o.field) || []; const mul = o.mul || 1; vals = mul === 1 ? raw : raw.map((v) => (v == null ? null : v * mul)); }
      const land = []; for (let i = 0; i < N; i++) if (isLand(i) && vals[i] != null) land.push(vals[i]);
      const sc = makeScale(land, { palette: o.palette || 'gold', scale: o.scale || 'auto', domain: o.domain, lowQ: o.lowQ, highQ: o.highQ });
      const unit = o.unit ?? store.fieldMeta(o.layer, o.field)?.unit ?? '';
      const f = o.fmtV || ((v) => fmt(v, unit));
      const nul = nullCount(vals);
      const m = typeof o.meta === 'function' ? o.meta(o) : o.meta || {};
      const note = [m.note, nul ? `灰色 ${nul} 格无数据` : '', sc.scale === 'log' ? '对数色阶' : ''].filter(Boolean).join('；');
      return {
        values: vals,
        color: (i) => outsideFill(i) || (vals[i] == null ? nd(i) : sc.color(vals[i])),
        legend: { type: 'scale', scale: sc, unit },
        tooltip: (i) => (isLand(i) ? `${o.tipLabel || o.label || L.label}：<b>${vals[i] == null ? '无数据' : f(vals[i])}</b>${o.tip ? o.tip(i) : ''}` : ''),
        legendExtra: subChips(this) + metaHtml({ ...m, note }, o.extra ? o.extra() : ''),
        ov: o.ov || [],
      };
    },
  };
  return L;
}
const small = (s) => (s ? `<div class="tt-sub">${s}</div>` : '');

// ---------- 地形（默认视角） ----------
function terrainColorFn(store, { dim = 0 } = {}) {
  const T = hx('civ', 'terrain'), R = hx('civ', 'relief'), F = hx('civ', 'feature'), E = hx('terrain', 'elevMean');
  const col = memo((key) => {
    const [t, r, f, e] = key.split('|');
    let c = (TERRAIN[t] || TERRAIN.plains)[1];
    if (f && FEATURE_TINT[f]) c = mix(c, FEATURE_TINT[f][0], FEATURE_TINT[f][1]);
    if (r === 'hills') c = mix(c, '#3a2e1c', 0.16);
    if (r === 'mountains') c = mix(c, +e >= 4 ? '#9c9184' : '#6e6253', t === 'snow' ? 0.15 : 0.5);
    // 海拔分档的轻微明暗（高原更亮更灰）
    const ee = +e; if (t !== 'snow' && t !== 'ocean' && t !== 'coast' && t !== 'lake' && t !== 'foreign') c = mix(c, ee >= 3 ? '#c8c2b4' : '#000000', ee >= 3 ? 0.08 * (ee - 2) : 0.05 * (2 - ee));
    if (dim) c = mix(c, '#0b1420', dim);
    return c;
  });
  const band = (v) => (v == null ? 1 : v < 300 ? 0 : v < 1500 ? 1 : v < 3000 ? 2 : v < 4500 ? 3 : 4);
  return (i) => {
    const t = T?.[i]; if (!t) return outsideFill(i) || nd(i);
    return col(`${t}|${R?.[i] || ''}|${F?.[i] && F[i] !== 'none' ? F[i] : ''}|${band(E?.[i])}`);
  };
}
function terrainTip(i) {
  const t = hx('civ', 'terrain')?.[i], r = hx('civ', 'relief')?.[i], f = hx('civ', 'feature')?.[i];
  const parts = [TERRAIN[t]?.[0], r && r !== 'flat' ? RELIEF[r] : '', FEATURE[f] || ''].filter(Boolean);
  const e = hx('terrain', 'elevMean')?.[i], rn = hx('terrain', 'riverName')?.[i], dis = hx('terrain', 'riverDis')?.[i], lk = hx('terrain', 'lakeName')?.[i];
  const res = hx('civ', 'resource')?.[i];
  return `地形：<b>${parts.join(' · ') || '—'}</b>` + small([e != null ? `平均海拔 ${fmt(e, 'm')}` : '', rn ? `河流 ${esc(rn)}${dis ? `（${fmt(dis, 'm³/s')}）` : ''}` : '', lk ? `湖泊 ${esc(lk)}` : '', res ? `资源 ${RES_EMOJI[res] || ''}${esc(STORE.layers.civ.resources?.[res]?.label || res)}` : ''].filter(Boolean).join(' · '));
}
const TERRAIN_LENS = {
  id: 'civ:terrain', group: '文明', label: '地形', default: true, curated: true, layers: ['terrain', 'civ'],
  desc: '《文明》式地形：底面（草原/平原/沙漠/冻土/雪地）+ 起伏（丘陵/山脉）+ 地貌（森林/雨林/沼泽/冲积平原/绿洲），叠加河流湖泊',
  available: () => STORE.has('civ') && STORE.has('terrain'),
  compute(store) {
    // 有手绘地块（tiles.js）时用地块底色（小地图等与地图一致），地块本身由 tiles 画
    const flat = terrainColorFn(store), tl = APP?.tiles;
    const color = tl ? (i) => tl.groundColor(i) || flat(i) : flat;
    const T = TERRAIN, items = ['grassland', 'plains', 'desert', 'tundra', 'snow', 'coast', 'lake', 'ocean'].map((k) => [T[k][1], T[k][0]]);
    items.push([mix(T.grassland[1], '#3a2e1c', 0.16), '丘陵（▲纹）'], [mix(T.plains[1], '#6e6253', 0.5), '山脉（▲）'],
      [mix(T.grassland[1], FEATURE_TINT.forest[0], FEATURE_TINT.forest[1]), '森林'], [mix(T.grassland[1], FEATURE_TINT.jungle[0], FEATURE_TINT.jungle[1]), '雨林'],
      [mix(T.grassland[1], FEATURE_TINT.marsh[0], FEATURE_TINT.marsh[1]), '沼泽'], [mix(T.desert[1], FEATURE_TINT.floodplain[0], FEATURE_TINT.floodplain[1]), '冲积平原'],
      [mix(T.desert[1], FEATURE_TINT.oasis[0], FEATURE_TINT.oasis[1]), '绿洲'], ['#4a9bd1', '河流（流量≥30 m³/s）']);
    return {
      color, tooltip: terrainTip,
      legend: { type: 'cats', items },
      legendExtra: metaHtml({ year: '土地覆盖 2021；气候 1970–2000', res: '约 1 km 海拔/土地覆盖像素汇总到 25 km 格；气候为 10′（≈18 km）栅格', src: 'Terrain Tiles（SRTM 等）、ESA WorldCover 2021、Natural Earth 10m、HydroSHEDS、WorldClim 2.1', note: tl ? '分类规则见 sources/terrain.md。地块是示意画法：树木数随格内林地份额、田块随耕地份额、城镇随建成区份额、雪顶随格内最高海拔与冰雪份额；位置与形状不是实测' : '分类规则见 sources/terrain.md；放大后显示山丘符号、林地纹理与资源图标' }),
      ov: tl ? ['rivers', 'resZoom', 'wonders'] : ['terrainTex', 'rivers', 'resZoom', 'wonders'],
      tiles: { mode: 'full' },
    };
  },
};

// ---------- 资源 ----------
const RESOURCE_LENS = {
  id: 'civ:resource', group: '文明', label: '资源', curated: true, layers: ['terrain', 'civ'],
  desc: '战略 / 奢侈 / 加成资源：每格最多一种，按各领域真实产量或矿点排名选出（规则见图例）',
  available: () => STORE.has('civ'),
  compute(store) {
    const base = terrainColorFn(store, { dim: 0.55 });
    const R = hx('civ', 'resource'), RES = store.layers.civ.resources || {};
    const cnt = {}; for (const r of R) if (r) cnt[r] = (cnt[r] || 0) + 1;
    const byClass = { strategic: [], luxury: [], bonus: [] };
    for (const [k, v] of Object.entries(RES)) (byClass[v.class] || (byClass[v.class] = [])).push(k);
    const extra = Object.entries(byClass).map(([c, ks]) => `<div class="lx-res"><b style="color:${RES_CLASS[c]?.[1]}">${RES_CLASS[c]?.[0] || c}</b>${ks.filter((k) => cnt[k]).map((k) => `<span title="${esc(RES[k].rule)}">${RES_EMOJI[k] || '◆'}${esc(RES[k].label)}<small>${cnt[k]}</small></span>`).join('')}</div>`).join('');
    return {
      color: (i) => (R[i] ? mix(base(i), RES_CLASS[RES[R[i]]?.class]?.[1] || '#888888', 0.28) : base(i)),
      tiles: { mode: 'dim', dim: 0.5, alpha: 0.45, tint: (i) => (R[i] ? RES_CLASS[RES[R[i]]?.class]?.[1] || null : null) },
      tooltip: (i) => { const r = R[i]; if (!r) return isLand(i) ? '资源：无' : ''; const m = RES[r] || {}; return `资源：<b>${RES_EMOJI[r] || ''} ${esc(m.label || r)}</b>（${RES_CLASS[m.class]?.[0] || ''}）${small(esc(m.rule))}`; },
      legend: { type: 'cats', items: Object.entries(RES_CLASS).map(([, [n, c]]) => [c, n]) },
      legendExtra: extra + metaHtml({ year: '随来源：矿点 2007–2026、作物 2010 格局/2025 总量、牲畜 2015、煤气 2024', res: '格（25 km）；每格只记一种资源（战略 > 奢侈 > 加成，同类越稀有越优先）', src: 'civ 合成（energy / mining / agriculture 图层，pipeline/80-civ.mjs）', note: '鼠标悬停图标名可看选取规则；格数反映制图覆盖，不等于储量' }),
      ov: ['resIcons', 'wonders'],
    };
  },
};

// ---------- 六种产出 + 综合 ----------
function yieldTip(i) {
  const parts = Object.entries(YIELD).map(([k, [n, e]]) => { const v = hx('civ', k)?.[i]; return v == null ? '' : `${e}${fmt(v)}`; }).filter(Boolean);
  return parts.length ? small(parts.join('　')) : '';
}
function yieldMeta(key) {
  return () => {
    const civ = STORE.layers.civ, nat = civ?.nation || {}, F = civ?.civ?.yieldFormulas?.[key];
    const parts = F?.parts?.map((p) => `${p.label || flabel(p.layer, p.field)} ${Math.round(p.weight * 100)}%`).join(' + ');
    return {
      year: '随分量（GDP 2025、粮食 2025 校准、R&D 2025 …）',
      res: '格级合成；GDP 为县级摊分，R&D、粮食总量、信众比例为省级值的空间分配（非格内实测）',
      src: `国家统计局等，详见百科「产出」${parts ? '：' + parts : ''}`,
      note: [nat.pointMeaning?.[key], `全国大陆陆地格合计 ${fmt(nat.yields?.[key] || 100000)} 点（${nat.scope || ''}）`].filter(Boolean).join('；'),
    };
  };
}
const STORE_DESC = { food: '粮食 + 种植业/牲畜', production: '二产增加值 + 发电 + 采掘', gold: 'GDP', science: 'R&D + 科研机构 + Nature Index', culture: '文化遗产 + 旅游', faith: '宗教场所 + 信众估计' };
const YIELD_LENSES = Object.entries(YIELD).map(([k, [n, e, pal]]) => scaleLens({
  id: 'civ:' + k, group: '文明', label: n, layer: 'civ', field: k, layers: ['civ'], palette: pal, scale: 'log', unit: '点',
  desc: `《文明》${n}产出（${STORE_DESC[k]}）`, meta: yieldMeta(k), tip: yieldTip, tipLabel: `${e} ${n}`, ov: ['resZoom', 'wonders'],
}));
const TOTAL_LENS = scaleLens({
  id: 'civ:total', group: '文明', label: '产出', layer: 'civ', field: 'yieldScore', layers: ['civ'], palette: 'gold', scale: 'log',
  desc: '综合产出：六项产出各除以全国格均值后的平均（1 = 全国平均格）',
  fmtV: (v) => fmt(v) + ' 倍', meta: () => ({ ...yieldMeta('gold')(), src: 'civ 合成：食物、生产力、金币、科技、文化、信仰六项等权', note: `1 = 全国平均格（每格约 ${fmt(STORE.layers.civ?.nation?.meanYieldPerHex)} 点）` }),
  tip: yieldTip, tipLabel: '综合产出', ov: ['resZoom', 'wonders'],
});

// 格人口的口径按地区不同（见 population.hex.pop 字段说明）
function popMethod(i) {
  const c = STORE.countyOfHex(i); if (!c) return '县人口按栅格摊到格';
  if (c.prov === 710000 || /金门/.test(c.name)) return 'WorldPop 2020 原值，非普查';
  if (c.prov === 810000 || c.prov === 820000) return '港澳 2021 普查分区人口按 WorldPop 栅格分配';
  return '七普县人口按 WorldPop 栅格摊到格';
}
// ---------- 社会 ----------
const SOCIAL = [
  scaleLens({
    id: 'soc:density', group: '社会', label: '人口密度', layer: 'population', field: 'density', palette: 'magma', scale: 'log',
    desc: '常住人口密度（人/km²）',
    meta: { year: '2020（第七次人口普查）', res: '县级七普人口，在县内按 WorldPop 1 km 栅格分配到格', src: '国家统计局七普分县资料；WorldPop 2020 1 km（台湾、金门为 WorldPop 原值）' },
    tip: (i) => small(`本格人口 ${fmt(hx('population', 'pop')?.[i], '人')}（${popMethod(i)}）`),
  }),
  scaleLens({
    id: 'soc:income', group: '社会', label: '收入', layer: 'livelihood', field: 'income', palette: 'gold', scale: 'linear', unit: '元',
    desc: '居民人均可支配收入（元/年）',
    meta: () => ({ year: '2023 为主（57 市为 2022）', res: '地级市或省级值铺满辖区所有格：' + resStats('livelihood', 'incomeRes', { 2: '地级直报', 1.5: '地级城乡加权估算', 1: '省级' }), src: '各市统计公报（tjcn.org 转载）、国家统计局分省数据' }),
    tip: (i) => small(`城镇 ${fmt(hx('livelihood', 'incomeUrban')?.[i], '元')} · 农村 ${fmt(hx('livelihood', 'incomeRural')?.[i], '元')} · 口径 ${({ 2: '地级直报', 1.5: '地级估算', 1: '省级' })[hx('livelihood', 'incomeRes')?.[i]] || '—'}`),
  }),
  scaleLens({
    id: 'soc:edu', group: '社会', label: '学历', layer: 'census', field: 'collegePer100k', palette: 'blues', scale: 'linear',
    desc: '每 10 万人中大专及以上文化程度人数',
    meta: () => ({ year: '2020（第七次人口普查）', res: '行政单位值铺满辖区：' + resStats('census', 'eduRes', { 3: '县区', 2: '地市', 1: '省' }), src: '七普公报（国家统计局及各省/市统计局）' }),
    tip: (i) => small(`15 岁以上平均受教育 ${fmt(hx('census', 'avgYears15')?.[i], '年')} · 文盲率 ${pct(hx('census', 'illiteracyRate')?.[i])}`),
  }),
  scaleLens({
    id: 'soc:ethnic', group: '社会', label: '民族', layer: 'census', field: 'minorityShare', palette: 'purples', scale: 'linear', mul: 100, unit: '%', domain: [0, 100],
    desc: '少数民族人口占比 / 最大少数民族',
    subs: [{ key: 'share', label: '少数民族占比' }, { key: 'top', label: '最大少数民族', compute: ethnicTopCompute }],
    meta: () => ({ year: '2020（第七次人口普查）', res: '行政单位值铺满辖区：' + resStats('census', 'ethRes', { 3: '县区', 2: '地市', 1: '省' }), src: '七普民族人口（国家统计局及各省统计局）' }),
    fmtV: (v) => v.toFixed(1) + '%', tip: ethnicTip, tipLabel: '少数民族占比',
  }),
  scaleLens({
    id: 'soc:aging', group: '社会', label: '老龄化', layer: 'population', field: 'share65p', palette: 'reds', scale: 'linear',
    desc: '65 岁及以上人口占比（%）',
    meta: { year: '2020（第七次人口普查）', res: '县级：格取其主导县的值', src: '七普分县资料（维基百科汇编）' },
    fmtV: (v) => fmt(v) + '%',
    tip: (i) => { const v = hx('population', 'share0_14')?.[i]; return small(`0–14 岁 ${v == null ? '—' : fmt(v) + '%'}`); },
  }),
  scaleLens({
    id: 'soc:urban', group: '社会', label: '城镇化', layer: 'population', field: 'urbanRate', palette: 'teal', scale: 'linear', domain: [0, 100],
    desc: '城镇人口占常住人口比例（%）',
    meta: { year: '2020（第七次人口普查）', res: '县级：格取其主导县的值', src: '七普分县资料' },
    fmtV: (v) => fmt(v) + '%',
    tip: (i) => { const v = hx('population', 'growth1020')?.[i]; return small(`2010→2020 人口增长 ${v == null ? '—' : fmt(v) + '%'}`); },
  }),
];
function ethnicTip(i) {
  const list = STORE.layers.census?.civ?.ethnicList || [];
  const top = hx('census', 'topMinorityIdx')?.[i], al = hx('census', 'autonomousLevel')?.[i], ae = hx('census', 'autonomousEthnicIdx')?.[i];
  return small([top != null ? `最大少数民族 ${esc(list[top] || top)}` : '', al ? `${['', '自治县/旗', '自治州', '自治区'][al]}（${esc(list[ae] || '')}）` : ''].filter(Boolean).join(' · '));
}
function ethnicTopCompute(store) {
  const list = store.layers.census.civ?.ethnicList || [];
  const top = hx('census', 'topMinorityIdx'), sh = hx('census', 'minorityShare');
  const cnt = new Map(); for (let i = 0; i < top.length; i++) if (isLand(i) && top[i] != null && sh[i] >= 0.1) cnt.set(top[i], (cnt.get(top[i]) || 0) + 1);
  const ranked = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k]) => k);
  const col = new Map(ranked.map((k, j) => [k, CAT_COLORS[j % CAT_COLORS.length]]));
  return {
    color: (i) => outsideFill(i) || (sh[i] == null ? nd(i) : sh[i] < 0.1 ? '#39404a' : mix(col.get(top[i]) || '#8a8f99', '#0b1420', 0.35 - Math.min(0.35, sh[i] * 0.4))),
    tooltip: (i) => (isLand(i) ? `少数民族占比：<b>${pct(sh[i])}</b>${ethnicTip(i)}` : ''),
    legend: { type: 'cats', items: [...ranked.map((k) => [col.get(k), list[k] || k]), ['#8a8f99', '其他民族'], ['#39404a', '少数民族 < 10%']] },
    legendExtra: subChips(this) + metaHtml({ year: '2020（第七次人口普查）', res: '行政单位值铺满辖区：' + resStats('census', 'ethRes', { 3: '县区', 2: '地市', 1: '省' }), src: '七普民族人口', note: '只给少数民族占比 ≥ 10% 的格着色；颜色越亮占比越高' }),
    ov: [],
  };
}

// ---------- 经济 ----------
const SECTOR = [['#7ec46a', '第一产业'], ['#e0843c', '第二产业'], ['#5fb3d9', '第三产业']];
function sectorCompute(store) {
  const P = hx('economy', 'gdpPrimary'), S = hx('economy', 'gdpSecondary'), T = hx('economy', 'gdpTertiary');
  // 主导产业着色：份额 1/3 → 暗灰，份额 ≥ 80% → 纯色（分 8 档）
  const BASE = '#3a4250';
  const col = memo((k) => { const [j, t] = k.split(',').map(Number); return mix(BASE, SECTOR[j][0], 0.25 + 0.75 * t / 7); });
  const key = (r) => { let j = 0; if (r[1] > r[j]) j = 1; if (r[2] > r[j]) j = 2; const t = Math.max(0, Math.min(7, Math.round((r[j] - 1 / 3) / (0.8 - 1 / 3) * 7))); return j + ',' + t; };
  const share = (i) => { const p = P[i], s = S[i], t = T[i]; const sum = (p || 0) + (s || 0) + (t || 0); return p == null || !(sum > 0) ? null : [p / sum, s / sum, t / sum]; };
  return {
    color: (i) => { if (outsideFill(i)) return outsideFill(i); const r = share(i); if (!r) return nd(i); return col(key(r)); },
    tooltip: (i) => { if (!isLand(i)) return ''; const r = share(i); return r ? `产业结构：<b>${r.map((x, j) => `${['一', '二', '三'][j]}产 ${pct(x, 0)}`).join(' · ')}</b>${small(`本格 GDP ${fmt(hx('economy', 'gdp')?.[i], '亿元')}`)}` : '产业结构：无数据'; },
    legend: { type: 'cats', items: [...SECTOR.map(([c, n]) => [c, n.replace('第', '').replace('产业', '产') + '为主（≥80%）']), ...SECTOR.map(([c, n]) => [mix(BASE, c, 0.4), n.replace('第', '').replace('产业', '产') + '略多']), [NODATA, '无数据']] },
    legendExtra: metaHtml({ year: '2024', res: '县级三次产业结构（县级实报，缺失时沿用地级市或省的结构）', src: '各省市统计局 / 统计公报（economy 图层）', note: '颜色 = 增加值最大的产业；越鲜艳该产业占比越高（份额 ≤ 1/3 近灰）' }),
    ov: [],
  };
}
const fuelLegend = () => catsHtml(Object.values(FUEL).map(([n, c]) => [c, n]));
const ECON = [
  scaleLens({
    id: 'eco:gdp', group: '经济', label: 'GDP 密度', layer: 'economy', field: 'gdpDensity', palette: 'gold', scale: 'log',
    desc: '每平方公里地区生产总值（亿元/km²）',
    meta: { year: '2024', res: '县级 GDP（无县级官方值时由地级值按夜光栅格×人口拆分），县内按人口摊到格', src: '各省市统计局/统计公报、维基百科汇编；Chen 2022 夜光 GDP 栅格（仅作权重）' },
    tip: (i) => small(`本格 GDP ${fmt(hx('economy', 'gdp')?.[i], '亿元')}`),
  }),
  scaleLens({ id: 'eco:sector', group: '经济', label: '产业结构', layer: 'economy', layers: ['economy'], desc: '三次产业增加值构成', compute: sectorCompute }),
  scaleLens({
    id: 'eco:energy', group: '经济', label: '能源', layer: 'energy', field: 'genEstGWh', palette: 'dimgold', scale: 'log',
    desc: '估算年发电量（底色）+ 电厂（按燃料着色、按装机定大小）',
    meta: { year: '发电量 2025；电厂装机 ~2020（WRI GPPD）+ Wikidata/OSM 补充', res: '电厂点位；发电量为分省分燃料总量按省内同燃料装机份额摊到电厂（估算）', src: 'Ember 分省发电量、WRI GPPD v1.3、Wikidata、OpenStreetMap' },
    extra: fuelLegend, ov: ['power'],
    tip: (i) => { const pl = pointsIn('energy', ['power_plant'], i).sort((a, b) => (b.props.capacityMW || 0) - (a.props.capacityMW || 0)); return small([`装机 ${fmt(hx('energy', 'capTotalMW')?.[i], 'MW')}`, ...pl.slice(0, 3).map((p) => `${FUEL[p.props.fuel]?.[0] || ''} ${esc(p.name)} ${fmt(p.props.capacityMW, 'MW')}`)].join('<br>')); },
  }),
  scaleLens({
    id: 'eco:mining', group: '经济', label: '矿产', layer: 'mining', field: 'mineralScore', palette: 'earth', scale: 'sqrt',
    desc: '非能源矿产得分（底色）+ 矿山矿床点位',
    meta: { year: '点位 2007–2026（USGS 等）', res: '矿点落格计分（每点 1 分，在产 +1，大型 +3）', src: 'USGS 矿产年报/MRDS、Wikidata、OpenStreetMap', note: '点位密度反映公开资料覆盖，不等于储量；○ 大型/主要矿 ● 一般矿点' },
    extra: () => catsHtml(MINE_GROUPS.map(([, n, c]) => [c, n])), ov: ['mines'],
    tip: (i) => { const ms = pointsIn('mining', ['mine'], i); return small([`矿点 ${fmt(hx('mining', 'mineralSites')?.[i], '处')}，大型 ${fmt(hx('mining', 'majorSites')?.[i])}`, ...ms.slice(0, 3).map((p) => `${esc(p.name)}（${esc(p.props.commodityZh || '')}）`)].join('<br>')); },
  }),
  scaleLens({
    id: 'eco:transport', group: '经济', label: '交通', layer: 'transport', field: 'accessIndex', palette: 'dimblue', scale: 'linear', domain: [0, 100], unit: '指数 0–100', fmtV: (v) => fmt(v) + ' / 100', tipLabel: '交通可达性',
    desc: '交通可达性指数（底色）+ 高铁 / 普铁 / 高速公路 + 机场 / 港口',
    meta: { year: '路网 OSM 2026-11；机场、港口吞吐量 2025', res: '线路长度按 500 m 细格去重后汇总到格；机场/港口点位', src: 'OpenStreetMap（Geofabrik）、中国民用航空局、交通运输部、NGA World Port Index' },
    extra: () => catsHtml([['#ffd76a', '高铁'], ['#c8ced6', '普速铁路'], ['#e07b39', '高速公路'], ['#ffffff', '✈ 机场（按旅客量）'], ['#5fb3d9', '⚓ 港口（按货物量）']]), ov: ['transport'],
    tip: (i) => { const ap = pointsIn('transport', ['airport'], i)[0], pt = pointsIn('transport', ['port'], i)[0]; return small([`高铁 ${fmt(hx('transport', 'hsrKm')?.[i], 'km')} · 高速 ${fmt(hx('transport', 'expresswayKm')?.[i], 'km')} · 普铁 ${fmt(hx('transport', 'railKm')?.[i], 'km')}`, `到最近高铁站 ${fmt(hx('transport', 'distHsrStationKm')?.[i], 'km')}`, ap ? `✈ ${esc(ap.name)} ${fmt(ap.props.pax2025, '人次')}（2025）` : '', pt ? `⚓ ${esc(pt.name)} ${fmt(pt.props.cargo10kt2025, '万吨')}（2025）` : ''].filter(Boolean).join('<br>')); },
  }),
  // 高铁通达（估算）：到北京 / 上海 / 广州 / 成都最短几小时（pipeline/89-hsr-access.mjs；OSM 线网 + 固定假设，非时刻表）
  scaleLens({
    id: 'eco:hsrtime', group: '经济', label: '高铁通达（估算）', layer: 'hsraccess', field: 'hsrTimeBJ', unit: '小时', scale: 'linear', domain: [1, 16],
    palette: ['#fff6d6', '#f7dc8f', '#e8b64c', '#c98f22', '#9c6c17', '#6b4a12', '#3d2c0c', '#1a1408'], // 时间越短越亮
    desc: '从格子到目标城市的最短时间估算：地面接驳 + 高铁 / 铁路乘车（不是时刻表）',
    subs: [['hsrTimeBJ', '到北京'], ['hsrTimeSH', '到上海'], ['hsrTimeGZ', '到广州'], ['hsrTimeCD', '到成都']].map(([f, n]) => ({ key: f, label: n, field: f, tipLabel: n + '最短（估算）' })),
    meta: () => { const M = STORE.layers.hsraccess?.meta?.method || {}; return {
      year: 'OSM 线网 2026-11', res: '格中心 → 最近 8 个高铁站中最快的一个',
      src: 'OpenStreetMap 铁路线与车站（ODbL）；不使用 12306 时刻表',
      note: `估算：接驳 = 直线距离 × ${M.DETOUR ?? 1.3} ÷ ${M.ROAD_KMH ?? 60} km/h；乘车 = 线网最短路，高铁按标注速度 × ${M.F_HSR ?? '—'}（用京沪最快车次校准），普速 × ${M.F_RAIL ?? 0.6}；不含换乘候车与班次。离高铁站 300 km 以上的地区可靠性低；约 600 km 内没有高铁站的格子（西藏西部、新疆部分地区）不估算，显示为灰色` }; },
    fmtV: (v) => { const h = Math.floor(v), m = Math.round((v - h) * 60); return h ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分`; },
    tip: (i) => { const km = hx('hsraccess', 'hsrStationKm')?.[i]; return km == null ? '' : small(`最近高铁站约 ${fmt(km)} km${km > 300 ? ' · 远离高铁，估算可靠性低' : ''}`); },
  }),
];
export const MINE_GROUPS = [
  [['gold', 'silver', 'pgm'], '贵金属', '#ffd54a'],
  [['rareEarth', 'lithium', 'rareMetals', 'uranium'], '稀土/锂/稀散', '#c77dff'],
  [['iron', 'manganese', 'chromium', 'vanadium', 'titanium', 'steelPlant', 'nickelCobalt', 'molybdenum'], '黑色/合金金属', '#d0603a'],
  [['copper', 'leadZinc', 'tin', 'aluminium', 'antimony', 'tungsten', 'mercury'], '有色金属', '#f0a04b'],
  [[], '非金属/其他', '#9fb3c8'],
];

// ---------- 环境 ----------
const HAZ_META = {
  riskTotal: { year: '地震 1900–2026；台风 1980–2025；气候 1970–2000', src: 'USGS ComCat、GEM 断层、IBTrACS、JRC GloFAS、WorldClim、NASA 滑坡易发性', res: '格中心邻域或格内像素统计（各分项不同）' },
  riskQuake: { year: '1900–2026（M≥5）', src: 'USGS ComCat；GEM Global Active Faults', res: '格中心 50 km 内的震中统计；断层目录在华北以东部分缺失', ov: ['quake'] },
  riskTyphoon: { year: '1980–2025', src: 'NOAA IBTrACS（西北太平洋）', res: '路径经过格中心 100 km 内', ov: ['typhoon'] },
  riskFlood: { year: 'GloFAS v2.1.2（2025–2026 发布）', src: 'EC JRC / Copernicus EMS 百年一遇洪水图', res: '约 90 m 像素在格内的淹没比例（已剔除可疑水深掩膜）' },
  riskDrought: { year: '1970–2000 常年值', src: 'WorldClim 2.1', res: '10′（≈18 km）栅格在格中心插值' },
  riskLandslide: { year: '2017（2023 版文件）', src: 'NASA 全球滑坡易发性图', res: '1 km 像素在格内平均' },
  riskDust: { year: '1970–2000 常年值', src: 'WorldClim 2.1（柯本类型 + 干燥度）', res: '10′ 栅格；纯气候代理，无沙尘观测' },
};
const HAZ_SUBS = [['riskTotal', '综合'], ['riskQuake', '地震'], ['riskTyphoon', '台风'], ['riskFlood', '洪水'], ['riskDrought', '干旱'], ['riskLandslide', '滑坡'], ['riskDust', '沙尘']];
const HAZ_ZH = { quake: '地震', typhoon: '台风', flood: '洪水', drought: '干旱', landslide: '滑坡', dust: '沙尘' };
function hazTip(i) {
  const v = (k) => hx('hazards', k)?.[i];
  const m = v('riskMain');
  return small([m ? `主要灾害 ${HAZ_ZH[m] || m}` : '', HAZ_SUBS.slice(1).map(([k, n]) => `${n} ${v(k) == null ? '—' : v(k).toFixed(2)}`).join(' · '), v('eqMaxMag') ? `50 km 内最大地震 M${v('eqMaxMag')}（${v('eqMaxYear') || '?'}）` : ''].filter(Boolean).join('<br>'));
}
const ENV = [
  scaleLens({
    id: 'env:hazard', group: '环境', label: '灾害风险', layer: 'hazards', field: 'riskTotal', palette: 'heat', scale: 'linear', domain: [0, 1], unit: '0–1',
    desc: '综合 / 分项灾害风险指数（0–1，指数构造见说明）',
    subs: HAZ_SUBS.map(([k, n]) => ({ key: k, label: n, field: k, tipLabel: n === '综合' ? '综合灾害指数' : n + '风险', ov: HAZ_META[k].ov || [], domain: [0, k === 'riskTotal' ? 0.9 : 1] })),
    meta: (o) => ({ ...HAZ_META[o.field], note: fdesc('hazards', o.field).slice(0, 120) }),
    fmtV: (v) => v.toFixed(2), tip: hazTip,
  }),
  scaleLens({
    id: 'env:climate', group: '环境', label: '气候', layer: 'hazards', field: 'tAnn', palette: 'heat', scale: 'linear',
    desc: '年均气温 / 年降水量 / 柯本气候类型',
    subs: [{ key: 'tAnn', label: '年均气温', field: 'tAnn' }, { key: 'precip', label: '年降水', field: 'precip', palette: 'blues', scale: 'sqrt' }, { key: 'koppen', label: '柯本气候', compute: koppenCompute }],
    meta: { year: '1970–2000 常年值', res: '10′（≈18 km）栅格在格中心双线性插值（高原河谷城市偏冷）', src: 'WorldClim 2.1（Fick & Hijmans 2017）' },
    tip: (i) => small(`1 月 ${fmt(hx('hazards', 'tJan')?.[i], '°C')} · 7 月 ${fmt(hx('hazards', 'tJul')?.[i], '°C')} · 降水 ${fmt(hx('hazards', 'precip')?.[i], 'mm')} · ${esc(hx('hazards', 'koppen')?.[i] || '')}`),
  }),
  scaleLens({
    id: 'env:pm25', group: '环境', label: '空气质量', layer: 'hazards', field: 'pm25_2021', palette: 'smog', scale: 'linear', domain: [10, 75],
    desc: 'PM2.5 年均浓度（μg/m³）',
    subs: [{ key: '2021', label: '2021', field: 'pm25_2021', tipLabel: 'PM2.5（2021）' }, { key: '2013', label: '2013', field: 'pm25_2013', domain: [15, 120], tipLabel: 'PM2.5（2013）' },
      { key: 'chg', label: '2013→2021 变化', field: 'pm25Change', palette: ['#0f5e3a', '#2e8b57', '#79b36a', '#c7d77a', '#f2e27a', '#f5a443'], domain: [-65, -5], tipLabel: 'PM2.5 变化' }],
    meta: { year: '2013、2021 年均', res: '1 km 像素（隔 1 取 1，≈2 km）在格内平均', src: 'ChinaHighPM2.5 / CHAP V4（Wei Jing 等，Zenodo 10.5281/zenodo.6398971）', note: '参照：WHO《全球空气质量指南》（2021）年均指导值 5 μg/m³；GB 3095-2012 二级浓度限值 35 μg/m³（标准原文，非本图层数据）' },
    tip: (i) => small(`2013 ${fmt(hx('hazards', 'pm25_2013')?.[i])} → 2021 ${fmt(hx('hazards', 'pm25_2021')?.[i])} μg/m³`),
  }),
];
function koppenCompute(store) {
  const K = hx('hazards', 'koppen');
  const cnt = {}; for (let i = 0; i < K.length; i++) if (isLand(i) && K[i]) cnt[K[i]] = (cnt[K[i]] || 0) + 1;
  const codes = Object.keys(KOPPEN).filter((k) => cnt[k]);
  return {
    color: (i) => outsideFill(i) || (K[i] && KOPPEN[K[i]] ? mix(KOPPEN[K[i]][0], '#1a2430', 0.25) : nd(i)),
    tooltip: (i) => (isLand(i) ? `柯本气候：<b>${esc(K[i] || '—')} ${KOPPEN[K[i]]?.[1] || ''}</b>` : ''),
    legend: { type: 'cats', items: codes.map((k) => [mix(KOPPEN[k][0], '#1a2430', 0.25), `${k} ${KOPPEN[k][1]}`]) },
    legendExtra: subChips(this) + metaHtml({ year: '1970–2000 常年值', res: '10′（≈18 km）栅格在格中心插值', src: 'WorldClim 2.1 月均温/月降水，按 Köppen–Geiger（Peel 2007 / Beck 2018，C/D 以 0 °C 分界）计算', note: '颜色沿用 Beck 2018 柯本图配色' }),
    ov: [],
  };
}

// ---------- 文明组：科技 / 文化 / 信仰 加点位 ----------
function withOv(L, ov) { const c = L.compute; L.compute = function (s) { const r = c.call(this, s); r.ov = [...r.ov, ...ov]; return r; }; return L; }

// ---------- 安装 ----------
export async function install(app) {
  APP = app; STORE = app.store;
  if (!document.getElementById('css-lenses')) { const l = document.createElement('link'); l.id = 'css-lenses'; l.rel = 'stylesheet'; l.href = 'css/lenses.css'; document.head.appendChild(l); }
  // 科技 / 文化 / 信仰 视角同时加载对应领域的点要素
  const byId = Object.fromEntries(YIELD_LENSES.map((L) => [L.id, L]));
  byId['civ:science'].layers = ['civ', 'science']; withOv(byId['civ:science'], ['univ']);
  byId['civ:culture'].layers = ['civ', 'culture']; withOv(byId['civ:culture'], ['heritage']);
  byId['civ:faith'].layers = ['civ', 'religion']; withOv(byId['civ:faith'], ['faith']);
  for (const id of ['civ:science', 'civ:culture', 'civ:faith']) { const L = byId[id], tip0 = L.compute; L.compute = function (s) { const r = tip0.call(this, s); const t = r.tooltip; r.tooltip = (i) => t(i) + pointTip(id, i); return r; }; }

  const curated = [TERRAIN_LENS, TOTAL_LENS, byId['civ:food'], byId['civ:production'], byId['civ:gold'], byId['civ:science'], byId['civ:culture'], byId['civ:faith'], RESOURCE_LENS, ...SOCIAL, ...ECON, ...ENV];
  for (const L of curated) L._store = STORE;
  // 把原有视角（自动逐字段视角 + 行政区）收进「更多…」
  const LENSES = app.LENSES;
  for (const L of LENSES) {
    if (L.curated) continue;
    L.more = true; L.default = false;
    const avail = L.available.bind(L);
    L.moreAvailable = avail;
    L.available = () => false; // 不进视角栏；setLens(L) 仍可用
  }
  LENSES.unshift(...curated);
  // 预载默认视角和常驻叠加层要用的图层
  await Promise.all(['terrain', 'civ'].map((id) => STORE.layer(id)));

  setupMoreMenu(app);
  setupLegendHook(app);
}

function pointTip(id, i) {
  if (id === 'civ:science') { const u = pointsIn('science', ['university'], i); if (!u.length) return ''; const top = u.slice().sort((a, b) => (b.props.dfc ? 1 : 0) - (a.props.dfc ? 1 : 0)); return small(`高校 ${u.length} 所：${top.slice(0, 3).map((p) => esc(p.name)).join('、')}${u.length > 3 ? '…' : ''}`); }
  if (id === 'civ:culture') { const w = pointsIn('culture', ['whs', 'a5', 'museum1'], i); if (!w.length) return ''; return small(w.slice(0, 3).map((p) => `${({ whs: '世界遗产', a5: '5A', museum1: '一级博物馆' })[p.kind]} ${esc(p.name)}`).join('<br>')); }
  if (id === 'civ:faith') { const w = pointsIn('religion', ['key_temple', 'key_taoist', 'holy_mountain'], i); if (!w.length) return ''; return small(w.slice(0, 3).map((p) => esc(p.name)).join('、')); }
  return '';
}

// ---------- 「更多…」下拉 ----------
function setupMoreMenu(app) {
  const bar = document.getElementById('lensbar');
  let menu = null;
  const close = () => { menu?.remove(); menu = null; };
  const open = (btn) => {
    close();
    menu = document.createElement('div'); menu.id = 'more-lenses';
    const groups = new Map();
    for (const L of app.LENSES) { if (!L.more || !(L.moreAvailable ? L.moreAvailable() : true)) continue; if (!groups.has(L.group)) groups.set(L.group, []); groups.get(L.group).push(L); }
    const n = [...groups.values()].reduce((s, a) => s + a.length, 0);
    menu.innerHTML = `<div class="ml-head"><input type="search" placeholder="在 ${n} 个字段视角中搜索…"><button class="ml-x" title="关闭">×</button></div><div class="ml-body">${[...groups].map(([g, list]) => `<div class="ml-g"><div class="ml-gt">${esc(g)}</div>${list.map((L) => `<button data-id="${esc(L.id)}" title="${esc(L.desc || '')}" class="${app.state.lens === L ? 'on' : ''}">${esc(L.label)}</button>`).join('')}</div>`).join('')}</div>`;
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    const w = Math.min(420, window.innerWidth - 16);
    menu.style.width = w + 'px'; menu.style.top = r.bottom + 6 + 'px';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    const inp = menu.querySelector('input');
    inp.addEventListener('input', () => {
      const q = inp.value.trim();
      menu.querySelectorAll('.ml-g').forEach((g) => { let any = false; g.querySelectorAll('button').forEach((b) => { const hit = !q || b.textContent.includes(q) || g.firstChild.textContent.includes(q); b.style.display = hit ? '' : 'none'; any ||= hit; }); g.style.display = any ? '' : 'none'; });
    });
    menu.querySelector('.ml-x').onclick = close;
    menu.addEventListener('click', (e) => { const b = e.target.closest('button[data-id]'); if (!b) return; const L = app.LENSES.find((x) => x.id === b.dataset.id); close(); if (L) app.setLens(L); });
    if (window.innerWidth > 720) inp.focus();
  };
  document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target) && !e.target.closest('.more-btn')) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  const ensure = () => {
    if (bar.querySelector('.more-btn')) return;
    const g = document.createElement('div'); g.className = 'group more-group';
    g.innerHTML = '<button class="more-btn" title="全部数据字段（每个字段一个视角）">更多…</button>';
    g.querySelector('button').onclick = (e) => (menu ? close() : open(e.currentTarget));
    bar.appendChild(g); syncMore(app);
  };
  new MutationObserver(ensure).observe(bar, { childList: true });
  ensure();
}
function syncMore(app) {
  const b = document.querySelector('#lensbar .more-btn'); if (!b) return;
  const L = app.state.lens;
  const on = !!(L && L.more);
  b.classList.toggle('on', on);
  b.textContent = on ? `更多：${L.label}` : '更多…';
}

// ---------- 图例扩展（分项切换 + 年份/分辨率/来源） ----------
function setupLegendHook(app) {
  const leg = document.getElementById('legend'); if (!leg) return;
  const apply = () => {
    syncMore(app);
    if (leg.querySelector('.lx')) return;
    const res = app.state.lensRes, L = app.state.lens;
    if (!res || !L) return;
    let html = res.legendExtra || '';
    if (!html && L.more) { // 自动视角：补上图层年份
      const m = STORE.meta(L.layers?.[0]); if (m) html = metaHtml({ year: m.year, res: '见字段说明（行政单位值铺到格时以该单位为分辨率）' });
    }
    if (!html) return;
    const d = document.createElement('div'); d.className = 'lx'; d.innerHTML = html; leg.appendChild(d);
  };
  new MutationObserver(apply).observe(leg, { childList: true });
  leg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sub]'); if (!b) return;
    const L = app.state.lens; if (!L?.subs) return;
    L.sub = b.dataset.sub; app.setLens(L);
  });
  // 手机上图例可折叠
  leg.addEventListener('click', (e) => { if (e.target.closest('.lt')) leg.classList.toggle(window.innerWidth <= 720 ? 'expanded' : 'collapsed'); });
}
