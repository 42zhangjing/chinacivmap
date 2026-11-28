// 《文明》地块相邻加成 & 建城选址引擎（settler.js）
//   · 完全基于现有真实图层（terrain + civ，可选叠加 hazards / transport）
//   · 提供：
//     1) 选址透镜（sim:settler）：给大陆 18,493 格按 2 环（19 格，约 10,280 km²）真实地理条件打 0–100 分
//     2) 格子面板追加「建城选址与六大城区相邻加成」剖析，可一键高亮 2 环工作范围
//     3) 公共 API app.settler，供「开局选址大师」玩法与「治国沙盘」复用
import { makeScale, fmt } from './scales.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let APP = null, STORE = null, MAP = null;
let scoreCache = null; // Float32Array(N), NaN = 非陆地
let scoreWithHaz = false;

// 获取距中心格 radius 环内的全部格子（含中心格；radius=1 → 最多 7 格，radius=2 → 最多 19 格）
export function ringHexes(center, radius = 2) {
  if (!MAP || center < 0 || center >= MAP.N) return [];
  const nb = MAP.nb;
  const visited = new Set([center]);
  let frontier = [center];
  for (let step = 0; step < radius; step++) {
    const next = [];
    for (const u of frontier) {
      for (let d = 0; d < 6; d++) {
        const v = nb[u * 6 + d];
        if (v >= 0 && !visited.has(v)) { visited.add(v); next.push(v); }
      }
    }
    frontier = next;
  }
  return [...visited];
}

export function neighbors1(center) {
  const out = [];
  if (!MAP || center < 0) return out;
  for (let d = 0; d < 6; d++) {
    const j = MAP.nb[center * 6 + d];
    if (j >= 0) out.push(j);
  }
  return out;
}

export function gradeOf(score) {
  if (score >= 82) return { code: 'S', label: '天府宝地', col: '#f2d06b' };
  if (score >= 70) return { code: 'A', label: '沃野兴盛', col: '#84d97c' };
  if (score >= 55) return { code: 'B', label: '可居宜建', col: '#69b8e6' };
  if (score >= 38) return { code: 'C', label: '拓荒险阻', col: '#e09652' };
  return { code: 'D', label: '苦寒绝域', col: '#cf6458' };
}

// 评估单格建城选址评分（详细分解，返回 0..100 与各项细则）
export function evaluateHex(i) {
  const g = STORE.grid;
  if (i < 0 || g.county[i] < 0) return null;
  const T = STORE.layers.terrain?.hex || {};
  const C = STORE.layers.civ?.hex || {};
  const H = STORE.layers.hazards?.hex || null;
  const TR = STORE.layers.transport?.hex || null;
  const RES = STORE.layers.civ?.resources || {};

  const r1 = neighbors1(i);
  const r2 = ringHexes(i, 2);
  const landR2 = r2.filter((u) => g.county[u] >= 0);

  // 1. 水源分（0–24）：大河 / 湖泊 / 海岸
  const hasRiver = !!(T.river?.[i] || r1.some((u) => T.river?.[u]));
  const majorRiv = (T.riverDis?.[i] || 0) >= 400 || r1.some((u) => (T.riverDis?.[u] || 0) >= 600);
  const hasLake = C.terrain?.[i] === 'lake' || r1.some((u) => C.terrain?.[u] === 'lake' || (T.lakeFrac?.[u] || 0) > 0.12);
  const isCoast = !!(g.coast?.[i] || r1.some((u) => C.terrain?.[u] === 'coast'));
  let waterScore = 5;
  let waterTag = '内陆无大水系';
  if (majorRiv && isCoast) { waterScore = 24; waterTag = '通江达海（极佳淡水+海港）'; }
  else if (majorRiv) { waterScore = 22; waterTag = '大江大河淡水充沛'; }
  else if (hasRiver && isCoast) { waterScore = 21; waterTag = '临河靠海双水源'; }
  else if (hasRiver || hasLake) { waterScore = 18; waterTag = hasLake ? '临湖淡水源' : '河流淡水源'; }
  else if (isCoast) { waterScore = 14; waterTag = '滨海区位'; }

  // 2. 地形气候宜居分（0–26）
  const elev = T.elevMean?.[i] ?? 500;
  const slope = T.slopeMean?.[i] ?? 3;
  const tAnn = T.tAnn?.[i] ?? 12;
  const precip = T.precip?.[i] ?? 700;
  const elevPts = elev < 400 ? 10 : elev < 1000 ? 9 : elev < 1800 ? 7 : elev < 2800 ? 4.5 : elev < 4000 ? 2 : 0.5;
  const slopePts = slope < 2 ? 6 : slope < 5 ? 5 : slope < 10 ? 3.2 : slope < 16 ? 1.5 : 0.4;
  // 温和湿润最宜居（年均温 10–20°C、降水 550–1600mm）
  const tempPts = 5 * Math.exp(-Math.pow((tAnn - 15) / 11, 2));
  const rainPts = precip < 120 ? 0.5 : precip < 300 ? 1.8 : precip < 500 ? 3.2 : precip <= 1800 ? 5 : 4.2;
  const terrainScore = clamp(elevPts + slopePts + tempPts + rainPts, 1, 26);

  // 3. 2 环粮食与土地承载（0–22）
  let cropSum = 0, foodSum = 0;
  for (const u of landR2) {
    cropSum += T.lcCrop?.[u] || 0;
    foodSum += C.food?.[u] || 0;
  }
  const avgCrop = landR2.length ? cropSum / landR2.length : 0;
  const foodNorm = clamp(Math.log10(1 + foodSum) / 2.6, 0, 1);
  const foodScore = clamp(avgCrop * 14 + foodNorm * 10, 0, 22);

  // 4. 2 环资源、产能与区位（0–18）
  let nStrat = 0, nLux = 0, nBonus = 0, prodSum = 0, goldSum = 0, sciSum = 0, culSum = 0, wonderCnt = 0;
  const resSeen = new Set();
  for (const u of landR2) {
    prodSum += C.production?.[u] || 0;
    goldSum += C.gold?.[u] || 0;
    sciSum += C.science?.[u] || 0;
    culSum += C.culture?.[u] || 0;
    if (STORE.layers.civ?.wondersByHex?.[u]?.length) wonderCnt += STORE.layers.civ.wondersByHex[u].length;
    const rk = C.resource?.[u];
    if (rk && !resSeen.has(rk)) {
      resSeen.add(rk);
      const cls = RES[rk]?.class;
      if (cls === 'strategic') nStrat++;
      else if (cls === 'luxury') nLux++;
      else nBonus++;
    }
  }
  const resPts = clamp(nStrat * 3.5 + nLux * 2.8 + nBonus * 1.2, 0, 10);
  const prodNorm = clamp(Math.log10(1 + prodSum + goldSum * 0.6) / 3.4, 0, 1);
  const devPts = prodNorm * 8;
  const resourceScore = clamp(resPts + devPts, 0, 18);

  // 5. 安全与通达加权（0–10）
  let safeScore = 6.5;
  let hazNote = '';
  if (H?.riskTotal?.[i] != null) {
    const rk = H.riskTotal[i];
    safeScore = clamp(10 * (1 - rk * 0.85), 1.5, 10);
    if (rk >= 0.55) hazNote = '高自然灾害风险';
    else if (rk <= 0.22) hazNote = '灾害风险极低';
  } else {
    const isDes = C.terrain?.[i] === 'desert' || C.terrain?.[i] === 'snow' || C.terrain?.[i] === 'tundra';
    const isMtn = C.relief?.[i] === 'mountains';
    safeScore = isDes ? 3.5 : isMtn ? 4.5 : 7.5;
  }
  if (TR?.accessIndex?.[i] != null) {
    safeScore = clamp(safeScore * 0.65 + (TR.accessIndex[i] / 100) * 3.5, 1, 10);
  }

  const total = Math.round(clamp(waterScore + terrainScore + foodScore + resourceScore + safeScore, 5, 99));

  // 六大《文明 VI》风格城区相邻加成
  let mtnAdj = 0, hillAdj = 0, forestAdj = 0, jungleAdj = 0, stratAdj = 0, luxAdj = 0, cropAdj = 0, urbanAdj = 0, wonderAdj = 0;
  for (const u of [i, ...r1]) {
    if (C.relief?.[u] === 'mountains') mtnAdj++;
    if (C.relief?.[u] === 'hills') hillAdj++;
    if (C.feature?.[u] === 'forest') forestAdj++;
    if (C.feature?.[u] === 'jungle') jungleAdj++;
    if ((T.lcCrop?.[u] || 0) >= 0.38) cropAdj++;
    if ((T.lcBuilt?.[u] || 0) >= 0.12) urbanAdj++;
    if (STORE.layers.civ?.wondersByHex?.[u]?.length) wonderAdj++;
    const rk = C.resource?.[u];
    if (rk) {
      const cls = RES[rk]?.class;
      if (cls === 'strategic') stratAdj++;
      else if (cls === 'luxury') luxAdj++;
    }
  }
  const districts = [
    {
      id: 'campus', icon: '🎓', name: '学院', col: '#4fa3e0',
      bonus: clamp(mtnAdj + Math.floor(jungleAdj / 2) + ((C.science?.[i] || 0) > 15 ? 2 : (C.science?.[i] || 0) > 3 ? 1 : 0), 0, 6),
      why: [mtnAdj ? `邻山 ×${mtnAdj}` : '', jungleAdj >= 2 ? '雨林科研' : '', (C.science?.[i] || 0) > 3 ? '既有科教底蕴' : ''].filter(Boolean).join(' · ') || '普通平地',
    },
    {
      id: 'industrial', icon: '🏭', name: '工业区', col: '#d9823b',
      bonus: clamp(stratAdj * 2 + Math.floor(hillAdj / 2) + (majorRiv ? 2 : hasRiver ? 1 : 0), 0, 6),
      why: [stratAdj ? `战略矿产 ×${stratAdj}` : '', majorRiv ? '大河水运/水电' : '', hillAdj >= 2 ? '丘陵采掘' : ''].filter(Boolean).join(' · ') || '普通工坊',
    },
    {
      id: 'commercial', icon: '💰', name: '商业/港口', col: '#f2c94c',
      bonus: clamp((isCoast ? 2 : 0) + (hasRiver ? 2 : 0) + Math.min(2, urbanAdj) + (luxAdj ? 1 : 0), 0, 6),
      why: [isCoast ? '滨海良港' : '', hasRiver ? '临河商埠' : '', urbanAdj ? '城镇腹地' : '', luxAdj ? '奢侈品集散' : ''].filter(Boolean).join(' · ') || '内陆墟市',
    },
    {
      id: 'farm', icon: '🌾', name: '农耕粮仓', col: '#7fbf3f',
      bonus: clamp((hasRiver || hasLake ? 2 : 0) + Math.min(3, Math.ceil(cropAdj / 2)) + (C.feature?.[i] === 'floodplain' ? 2 : 0), 0, 6),
      why: [C.feature?.[i] === 'floodplain' ? '冲积沃土' : '', hasRiver ? '引水灌溉' : '', cropAdj ? `连片耕地 ${Math.round(avgCrop * 100)}%` : ''].filter(Boolean).join(' · ') || '耕作受限',
    },
    {
      id: 'theater', icon: '🎭', name: '剧院广场', col: '#b07ce0',
      bonus: clamp(wonderAdj * 2 + (culSum > 40 ? 2 : culSum > 8 ? 1 : 0) + (forestAdj + (hasLake ? 2 : 0) >= 3 ? 1 : 0), 0, 6),
      why: [wonderAdj ? `毗邻奇观 ×${wonderAdj}` : '', culSum > 8 ? '文脉丰厚' : '', hasLake ? '山水胜景' : ''].filter(Boolean).join(' · ') || '人文待兴',
    },
    {
      id: 'energy', icon: '⚡', name: '绿能基地', col: '#4fc2b0',
      bonus: clamp((majorRiv && (T.elevRange?.[i] || 0) >= 600 ? 3 : 0) + ((C.terrain?.[i] === 'desert' || elev >= 2400) && slope < 8 ? 3 : 0) + (isCoast ? 2 : 0) + (elev >= 1200 && precip < 500 ? 1 : 0), 0, 6),
      why: [majorRiv && (T.elevRange?.[i] || 0) >= 600 ? '大河高落差水电' : '', (C.terrain?.[i] === 'desert' || elev >= 2400) ? '强日照/风光资源' : '', isCoast ? '海上风电走廊' : ''].filter(Boolean).join(' · ') || '常规能源',
    },
  ].sort((a, b) => b.bonus - a.bonus);

  return {
    hex: i,
    score: total,
    grade: gradeOf(total),
    waterTag,
    hazNote,
    breakdown: {
      water: Math.round(waterScore),
      terrain: Math.round(terrainScore),
      food: Math.round(foodScore),
      resource: Math.round(resourceScore),
      safety: Math.round(safeScore),
    },
    ring2: landR2,
    yields2: { food: foodSum, production: prodSum, gold: goldSum, science: sciSum, culture: culSum },
    resources2: [...resSeen],
    wonderCnt,
    districts,
    bestDistrict: districts[0],
  };
}

// 批量计算全图选址评分（缓存，首次开启透镜时计算，约 25ms）
function computeAllScores() {
  const hasHaz = !!STORE.layers.hazards;
  if (scoreCache && scoreWithHaz === hasHaz) return scoreCache;
  const g = STORE.grid, N = g.count;
  const arr = new Float32Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    if (g.county[i] < 0) continue;
    const ev = evaluateHex(i);
    if (ev) arr[i] = ev.score;
  }
  scoreCache = arr;
  scoreWithHaz = hasHaz;
  return arr;
}

function makeSettlerLens() {
  return {
    id: 'sim:settler',
    group: '基础',
    label: '选址评分',
    curated: true,
    layers: ['terrain', 'civ'],
    desc: '《文明》开局选址透镜（规则模型）：按 2 环（19 格）水源、地形气候、耕地粮仓、资源产能与安全综合打分（0–100）',
    available: () => STORE.has('civ') && STORE.has('terrain'),
    compute(store) {
      const vals = Array.from(computeAllScores(), (v) => (isNaN(v) ? null : v));
      const CL = APP.mods.civlenses || {};
      const land = vals.filter((v) => v != null);
      const sc = makeScale(land, { palette: 'viridis', scale: 'linear', domain: [18, 92] });
      return {
        values: vals,
        color: (i) => CL.outsideFill?.(i) || (vals[i] == null ? (CL.nd ? CL.nd(i) : '#2a2f36') : sc.color(vals[i])),
        legend: { type: 'scale', scale: sc, unit: '分（0–100）' },
        tooltip: (i) => {
          if (store.grid.county[i] < 0) return '';
          const ev = evaluateHex(i);
          if (!ev) return '';
          return `开局选址：<b style="color:${ev.grade.col}">${ev.score} 分（${ev.grade.code} · ${ev.grade.label}）</b><div class="tt-sub">${esc(ev.waterTag)} · 最佳城区：${ev.bestDistrict.icon}${esc(ev.bestDistrict.name)} +${ev.bestDistrict.bonus}</div>`;
        },
        legendExtra: `<div class="lx-meta"><div><b>性质</b>规则模型推演（非官方统计）</div><div><b>算法</b>统计本格及周围 2 环 19 格（约 1 万 km²）的真实河流/海岸（24分）、海拔气候（26分）、耕地粮食（22分）、矿产产能（18分）与安全通达（10分）</div></div>`,
        ov: ['rivers', 'wonders'],
      };
    },
  };
}

// 格子面板里的《文明》选址与相邻加成卡片
function panelSection(i) {
  const ev = evaluateHex(i);
  if (!ev) return '';
  const top4 = ev.districts.slice(0, 4);
  const b = ev.breakdown;
  return `<div class="st-box">
    <div class="st-head">
      <span class="st-grade" style="--gc:${ev.grade.col}">${ev.grade.code}</span>
      <div><b>《文明》选址评估 · ${ev.score} / 100</b><small>${esc(ev.grade.label)} · ${esc(ev.waterTag)}${ev.hazNote ? ' · ' + esc(ev.hazNote) : ''}</small></div>
      <button type="button" class="st-ring-btn" data-st-ring="${i}" title="在地图上高亮 2 环 19 格工作范围">高亮 2 环</button>
    </div>
    <div class="st-bars">
      <span title="水源与滨海 ${b.water}/24">💧 水源 <b>${b.water}</b></span>
      <span title="海拔、坡度与气候 ${b.terrain}/26">⛰ 宜居 <b>${b.terrain}</b></span>
      <span title="2 环耕地与食物 ${b.food}/22">🌾 粮仓 <b>${b.food}</b></span>
      <span title="2 环资源与产能 ${b.resource}/18">⛏ 资源 <b>${b.resource}</b></span>
      <span title="灾害安全与通达 ${b.safety}/10">🛡 安全 <b>${b.safety}</b></span>
    </div>
    <div class="st-adj-t">推荐城区相邻加成 <small>（按真实地形/资源规则推演）</small></div>
    <div class="st-adj">${top4.map((d) => `<div class="st-ad" style="--dc:${d.col}"><span class="ic">${d.icon}</span><span class="nm">${esc(d.name)}</span><b class="bp">+${d.bonus}</b><small>${esc(d.why)}</small></div>`).join('')}</div>
  </div>`;
}

export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  if (!STORE.has('civ') || !STORE.has('terrain')) return;
  await Promise.all(['civ', 'terrain'].map((id) => STORE.layer(id)));

  // 注入轻量样式
  if (!document.getElementById('css-settler')) {
    const st = document.createElement('style');
    st.id = 'css-settler';
    st.textContent = `
      .st-box{margin:10px 0 4px;padding:10px 11px;border:1px solid var(--line);border-radius:6px;background:linear-gradient(135deg,rgba(201,164,92,0.08),rgba(0,0,0,0.28));}
      .st-head{display:flex;align-items:center;gap:9px;}
      .st-grade{flex:none;width:32px;height:32px;display:grid;place-items:center;border-radius:50%;font:700 16px var(--serif);color:#141008;background:radial-gradient(circle at 35% 30%,#fff6d2,var(--gc) 58%,#664c16);box-shadow:0 0 0 1.5px var(--gc),0 2px 6px #0008;}
      .st-head>div{flex:1;min-width:0;}
      .st-head b{display:block;font:700 13px var(--serif);color:var(--gold-bright);}
      .st-head small{display:block;font-size:11px;color:var(--ink-dim);line-height:1.35;}
      .st-ring-btn{flex:none;padding:3px 8px;border-radius:4px;border:1px solid rgba(201,164,92,0.55);background:rgba(0,0,0,0.35);color:var(--gold-bright);font:11.5px var(--serif);}
      .st-ring-btn:hover{border-color:var(--gold-bright);background:rgba(201,164,92,0.18);}
      .st-bars{display:flex;flex-wrap:wrap;gap:4px 8px;margin-top:7px;padding-top:6px;border-top:1px solid var(--line-soft);font-size:11px;color:var(--ink-dim);font-variant-numeric:tabular-nums;}
      .st-bars b{color:var(--ink);}
      .st-adj-t{margin:8px 0 5px;font:600 11.5px var(--serif);color:var(--gold);}
      .st-adj-t small{font:400 10.5px var(--sans);color:var(--ink-dim);}
      .st-adj{display:grid;grid-template-columns:1fr 1fr;gap:4px;}
      .st-ad{display:grid;grid-template-columns:18px 1fr auto;align-items:center;gap:1px 5px;padding:4px 6px;border-radius:4px;background:rgba(0,0,0,0.28);border:1px solid var(--line-soft);border-left:2.5px solid var(--dc);}
      .st-ad .ic{font-size:13px;}
      .st-ad .nm{font:600 11.5px var(--serif);color:var(--ink);}
      .st-ad .bp{font:700 12px var(--sans);color:var(--dc);}
      .st-ad small{grid-column:1/-1;font-size:10px;color:var(--ink-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    `;
    document.head.appendChild(st);
  }

  // 注册「选址评分」视角
  const lens = makeSettlerLens();
  lens._store = STORE;
  APP.LENSES.push(lens);
  APP.rebuildLensBar?.();

  // 格子面板追加建城分析
  APP.panelSections.push((i) => panelSection(i));

  // 点击「高亮 2 环」
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-st-ring]');
    if (!btn) return;
    const i = +btn.dataset.stRing;
    const list = ringHexes(i, 2);
    if (!list.length) return;
    MAP.highlight = new Set(list);
    MAP.selected = i;
    MAP.redraw();
    APP.flyTo?.({ hexes: list, padRight: window.innerWidth > 720 ? 380 : 0 });
  });

  app.settler = { evaluateHex, ringHexes, neighbors1, gradeOf, computeAllScores };
}
