// 🎯 游戏：「每日猜地块」+「城市对决」（顶栏入口）
//
// 每日猜地块
//   · 题目：按北京时间日期做种子（FNV-1a 哈希），从题库里固定选一个县级单位。全世界同一天同一题，不需要后端。
//     题库 = 大陆有网格格子、且 2025 年人口和 GDP 都有值的县级单位，按 adcode 排序（数据更新可能改变以后的题目映射）。
//   · 6 条线索逐条解锁（开局 1 条，每猜错一次多 1 条），全部来自现有数据：
//     地形（civ 格子地形 / 起伏）、所在大区（按省划分的七大地理分区）、人口量级（2025 年末常住人口估计）、
//     主导产业（县级三次产业结构）、GDP 量级（2025）、一个特征（境内奇观 / 资源 / 河流 / 沿海）。
//   · 6 次机会，猜县或城市（支持拼音），反馈直线距离（公里）和方向箭头；猜城市时以城市中心计距离。
//   · 分享：Wordle 式方块 + chinacivmap.com；连胜、战绩存在本机 localStorage。
// 城市对决
//   · 随机两座城市 + 一个指标（人口、GDP、人均 GDP、收入、大学文化程度、六项产出），猜哪个更高，连对计分。
//   · 只抽两城都有值的指标；最高分存本机。
import { noFaith } from './prefs.js';

let APP = null, STORE = null, T = null;
const NOSTATS = new Set([710000, 810000, 820000]);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isN = (v) => typeof v === 'number' && isFinite(v);
const LS = { get: (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 隐私模式等 */ } } };
const K_STATS = 'chinaciv.daily.stats.v1', K_TODAY = 'chinaciv.daily.today.v1', K_DUEL = 'chinaciv.duel.best.v1';
const SITE = 'https://chinaciv.chengyu.dev';

// ---------- 日期与种子 ----------
const todayCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京时间日期
const EPOCH = Date.UTC(2026, 10, 28); // 第 1 期 = 2026-11-28
const puzzleNo = (d) => Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - EPOCH) / 864e5) + 1;
function fnv1a(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; }

// ---------- 数据 ----------
const tv = (level, col, ad) => { const c = T?.[level]?.[col]; return c ? c.values?.[ad] ?? c.values?.[String(ad)] ?? null : null; };
let POOL = null, PLACES = null;
function pool() {
  if (POOL) return POOL;
  POOL = STORE.counties.filter((c) => !NOSTATS.has(c.prov) && (STORE.hexesOfCounty.get(c.adcode)?.length || 0) > 0 && isN(tv('county', 'population.pop2025', c.adcode)) && isN(tv('county', 'economy.gdp2025', c.adcode)))
    .sort((a, b) => a.adcode - b.adcode);
  return POOL;
}
// 可猜的地点：县级单位 + 城市（城市按其中心点算距离）
function places() {
  if (PLACES) return PLACES;
  const py = STORE.grid.py || {};
  const cityPt = new Map((STORE.layers.civ?.cities || []).map((c) => [c.adcode, c]));
  const out = [];
  for (const c of STORE.counties) if (!NOSTATS.has(c.prov) && isFinite(c.lon)) out.push({ kind: 'county', ad: c.adcode, name: c.name, sub: [STORE.cityName(c.city), STORE.provName(c.prov)].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '), lon: c.lon, lat: c.lat, py: py.county?.[c.idx] || '' });
  for (const [ad, c] of Object.entries(STORE.grid.cities)) {
    const p = cityPt.get(+ad); if (!p || !isFinite(p.lon) || NOSTATS.has(p.prov)) continue;
    // 不设区的市与其唯一县级单位同码：只列一次（作为县级单位）
    if (out.some((o) => o.kind === 'county' && o.ad === +ad)) continue;
    out.push({ kind: 'city', ad: +ad, name: c.name, sub: c.provName || '', lon: p.lon, lat: p.lat, py: py.city?.[ad] || '' });
  }
  PLACES = out; return out;
}
function search(q) {
  q = q.trim(); if (!q) return [];
  const ascii = /^[a-z]+$/i.test(q), l = q.toLowerCase();
  const hit = (p) => p.name.includes(q) || (ascii && p.py.split('|').some((x) => x.startsWith(l)));
  const rank = (p) => (p.name === q || p.name.startsWith(q) ? 0 : ascii && p.py.split('|')[0] === l ? 0 : 1) + (p.kind === 'city' ? 0 : 0.5);
  return places().filter(hit).sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length).slice(0, 7);
}

// ---------- 线索 ----------
const REGION = (prov) => { const p = Math.floor(prov / 10000); return p <= 15 ? '华北' : p <= 23 ? '东北' : p <= 37 ? '华东' : p <= 43 ? '华中' : p <= 46 ? '华南' : p <= 54 ? '西南' : '西北'; };
const REGION_NOTE = '七大地理分区：华北（京津冀晋蒙）、东北、华东（沪苏浙皖闽赣鲁）、华中（豫鄂湘）、华南（粤桂琼）、西南（渝川黔滇藏）、西北（陕甘青宁新）';
const bucket = (v, steps, fmt) => { for (let k = 0; k < steps.length; k++) if (v < steps[k]) return k === 0 ? `不到 ${fmt(steps[0])}` : `${fmt(steps[k - 1])}–${fmt(steps[k])}`; return `${fmt(steps[steps.length - 1])} 以上`; };
const TER = { grassland: '草原', plains: '平原', desert: '沙漠', tundra: '冻土', snow: '雪地', coast: '海岸', lake: '湖泊' };
const REL = { hills: '丘陵', mountains: '山地' };
function clues(c) {
  const H = STORE.layers.civ.hex, hexes = STORE.hexesOfCounty.get(c.adcode) || [];
  const count = (arr, f = (x) => x) => { const m = new Map(); for (const i of hexes) { const v = f(arr?.[i]); if (v) m.set(v, (m.get(v) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  // 地形：真实地表覆盖（ESA WorldCover 2021，terrain 图层 lc* 比例的县内平均）+ 起伏 + 平均海拔
  const TH = STORE.layers.terrain?.hex || {};
  const LC = [['lcCrop', '耕地'], ['lcTree', '林地'], ['lcGrass', '草地'], ['lcShrub', '灌丛'], ['lcBare', '裸地 / 荒漠'], ['lcSnow', '冰雪'], ['lcWater', '水域'], ['lcWetland', '湿地'], ['lcBuilt', '城镇建成区']];
  const lcAvg = LC.map(([k, n]) => [n, hexes.reduce((s, i) => s + (TH[k]?.[i] || 0), 0) / Math.max(1, hexes.length)]).sort((a, b) => b[1] - a[1]);
  const rel = count(H.relief, (r) => REL[r]);
  const elev = hexes.reduce((s, i) => s + (TH.elevMean?.[i] || 0), 0) / Math.max(1, hexes.length);
  const terTxt = `${lcAvg[0][1] > 0 ? `${lcAvg[0][0]}（约 ${Math.round(lcAvg[0][1] * 100)}%）` : '未知地表'}，${rel[0] && rel[0][1] >= hexes.length * 0.3 ? rel[0][0] : '地势平坦'}，平均海拔约 ${elev >= 1000 ? (Math.round(elev / 100) * 100).toLocaleString('zh-CN') : Math.round(elev / 10) * 10} 米`;
  const pop = tv('county', 'population.pop2025', c.adcode), gdp = tv('county', 'economy.gdp2025', c.adcode);
  const s2 = tv('county', 'economy.secondaryShare', c.adcode), s3 = tv('county', 'economy.tertiaryShare', c.adcode);
  let ind;
  if (isN(s2) && isN(s3)) { const s1 = Math.max(0, 100 - s2 - s3); const top = [['第一产业（农林牧渔）', s1], ['第二产业（工业、建筑）', s2], ['第三产业（服务业）', s3]].sort((a, b) => b[1] - a[1])[0]; ind = `${top[0]}占 GDP 约 ${Math.round(top[1])}%`; }
  else { const e2 = tv('county', 'census.secondaryShare', c.adcode), e3 = tv('county', 'census.tertiaryShare', c.adcode), e1 = tv('county', 'census.primaryShare', c.adcode); const top = [['农林牧渔', e1], ['工业、建筑', e2], ['服务业', e3]].filter(([, v]) => isN(v)).sort((a, b) => b[1] - a[1])[0]; ind = top ? `就业以${top[0]}为主（约 ${Math.round(top[1])}%，七普）` : '暂无产业结构数据'; }
  // 特征：境内奇观 > 战略 / 奢侈资源 > 河流 > 沿海 / 内陆
  let feat = null;
  const W = (STORE.layers.civ.wonders || []).filter((w) => hexes.includes(w.hex));
  if (W.length) feat = `境内有奇观「${W[0].name}」`;
  if (!feat) { const R = STORE.layers.civ.resources || {}; const rs = count(H.resource, (r) => (r && R[r] && R[r].class !== 'bonus' ? R[r].label : null)); if (rs.length) feat = `境内有资源「${rs[0][0]}」（${rs[0][1]} 格）`; }
  if (!feat) { const rv = STORE.layers.terrain?.hex?.riverName; const rn = rv ? count(rv) : []; if (rn.length) feat = `有「${rn[0][0]}」流经`; }
  if (!feat) feat = hexes.some((i) => H.terrain?.[i] === 'coast') ? '沿海' : '不靠海';
  return [
    ['⛰️', '地形', `地表以${terTxt}`],
    ['🧭', '所在大区', REGION(c.prov)],
    ['👥', '人口量级', bucket(pop, [1e5, 3e5, 6e5, 1e6, 2e6], (v) => (v >= 1e4 ? v / 1e4 + ' 万' : v)) + '（2025 年末，估计）'],
    ['🏭', '主导产业', ind],
    ['💰', 'GDP 量级', bucket(gdp, [50, 150, 300, 600, 1500], (v) => v + ' 亿元') + '（2025）'],
    ['✨', '特征', feat],
  ];
}

// ---------- 距离与方向 ----------
const R_EARTH = 6371;
function distKm(a, b) { const r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lon - a.lon) * r; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2; return 2 * R_EARTH * Math.asin(Math.sqrt(h)); }
function arrow(a, b) {
  const r = Math.PI / 180, y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r), x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  const deg = (Math.atan2(y, x) / r + 360) % 360; return ['⬆️', '↗️', '➡️', '↘️', '⬇️', '↙️', '⬅️', '↖️'][Math.round(deg / 45) % 8];
}
const square = (g) => (g.win ? '🟩' : g.km < 100 ? '🟨' : g.km < 300 ? '🟧' : g.km < 800 ? '🟥' : '⬛');

// ---------- 每日猜地块 ----------
let cur = null; // { date, no, ans, clues, guesses: [{ad, kind, name, km, dir, win}], done, win }
function loadToday() {
  const date = todayCN(), P = pool(); const ans = P[fnv1a('chinacivmap:' + date) % P.length];
  const saved = LS.get(K_TODAY, null);
  cur = { date, no: puzzleNo(date), ans, clues: clues(ans), guesses: [], done: false, win: false };
  if (saved?.date === date && saved.ans === ans.adcode) Object.assign(cur, { guesses: saved.guesses || [], done: !!saved.done, win: !!saved.win });
}
const saveToday = () => LS.set(K_TODAY, { date: cur.date, ans: cur.ans.adcode, guesses: cur.guesses, done: cur.done, win: cur.win });
function finish(win) {
  cur.done = true; cur.win = win; saveToday();
  const st = LS.get(K_STATS, { played: 0, wins: 0, streak: 0, maxStreak: 0, last: null, dist: [0, 0, 0, 0, 0, 0] });
  if (st.last !== cur.date) {
    const y = new Date(Date.UTC(+cur.date.slice(0, 4), +cur.date.slice(5, 7) - 1, +cur.date.slice(8, 10)) - 864e5).toISOString().slice(0, 10);
    st.played++;
    if (win) {
      st.wins++;
      st.streak = st.lastWin === y ? st.streak + 1 : 1; // 昨天也猜中才算连胜
      st.maxStreak = Math.max(st.maxStreak, st.streak); st.dist[cur.guesses.length - 1]++; st.lastWin = cur.date;
    } else st.streak = 0;
    st.last = cur.date; LS.set(K_STATS, st);
  }
}
function guess(p) {
  if (!cur || cur.done) return;
  if (cur.guesses.some((g) => g.ad === p.ad && g.kind === p.kind)) return;
  const a = cur.ans, win = p.kind === 'county' && p.ad === a.adcode;
  const km = win ? 0 : Math.round(distKm(p, a));
  cur.guesses.push({ ad: p.ad, kind: p.kind, name: p.name, km, dir: win ? '🎯' : arrow(p, a), win });
  if (win) finish(true); else if (cur.guesses.length >= 6) finish(false); else saveToday();
  renderDaily();
}
function shareText() {
  const st = LS.get(K_STATS, {});
  return `中华文明地图 · 每日猜地块 #${cur.no} ${cur.win ? cur.guesses.length : 'X'}/6\n${cur.guesses.map(square).join('')}\n${cur.guesses.map((g) => (g.win ? '🎯' : g.km + 'km' + g.dir)).join(' ')}\n${st.streak ? `🔥 连胜 ${st.streak}\n` : ''}${SITE}`;
}
function renderDaily() {
  const body = document.querySelector('#game .gm-pane'); if (!body) return;
  const nShown = cur.done ? 6 : Math.min(6, cur.guesses.length + 1);
  const st = LS.get(K_STATS, { played: 0, wins: 0, streak: 0, maxStreak: 0, dist: [0, 0, 0, 0, 0, 0] });
  const a = cur.ans;
  body.innerHTML = `
    <div class="gm-sub">#${cur.no} · ${cur.date}（北京时间）· 今天全国同一题。猜出这个<b>县级单位</b>（县、区、县级市、旗），也可以先猜城市缩小范围。</div>
    <ol class="gm-clues">${cur.clues.map(([ic, k, v], i) => `<li class="${i < nShown ? 'on' : ''}"><span class="ic">${ic}</span><b>${k}</b><span>${i < nShown ? esc(v) : `猜错 ${i} 次后解锁`}</span></li>`).join('')}</ol>
    <div class="gm-guesses">${Array.from({ length: 6 }, (_, k) => { const g = cur.guesses[k]; return g ? `<div class="gm-g ${g.win ? 'win' : ''}"><span class="sq">${square(g)}</span><span class="nm">${esc(g.name)}${g.kind === 'city' ? '<small>城市</small>' : ''}</span><span class="km">${g.win ? '猜中！' : g.km.toLocaleString('zh-CN') + ' km'}</span><span class="dir">${g.dir}</span></div>` : `<div class="gm-g empty"><span class="sq">▫️</span><span class="nm">第 ${k + 1} 次</span></div>`; }).join('')}</div>
    ${cur.done ? `
      <div class="gm-result ${cur.win ? 'win' : ''}">${cur.win ? `🎉 ${cur.guesses.length} 次猜中` : '今天没猜中'}：<b>${esc(a.name)}</b>（${esc(STORE.cityName(a.city))} · ${esc(STORE.provName(a.prov))}）</div>
      <div class="gm-acts"><button class="btn gm-share" type="button">📋 复制成绩</button><button class="btn gm-show" type="button">🗺️ 在地图上看</button></div>
      <div class="gm-stats"><span>已玩 <b>${st.played}</b></span><span>胜率 <b>${st.played ? Math.round(st.wins / st.played * 100) : 0}%</b></span><span>连胜 <b>${st.streak}</b></span><span>最长 <b>${st.maxStreak}</b></span></div>
      <div class="gm-note">明天 0 点（北京时间）出新题。</div>` : `
      <div class="gm-input"><input type="search" class="gm-q" placeholder="输入县 / 区 / 城市（支持拼音，如 bj、kunshan）" autocomplete="off" aria-label="猜一个县或城市"><div class="gm-dd" role="listbox"></div></div>`}
    <details class="gm-how"><summary>规则与数据</summary><p>距离是两地中心点的直线距离，箭头指向答案方向。方块：🟩 猜中，🟨 100 km 内，🟧 300 km 内，🟥 800 km 内，⬛ 更远。线索全部来自本图现有数据：地形（ESA WorldCover 2021 地表覆盖、格子起伏、平均海拔）、大区（${REGION_NOTE}）、人口（2025 年末县级估计，按市的 2025/2020 比例折算七普）、产业（县级三次产业结构）、GDP（2025）、特征（境内奇观、资源或河流）。战绩只存在你的浏览器里。</p></details>`;
  const inp = body.querySelector('.gm-q'), dd = body.querySelector('.gm-dd');
  if (inp) {
    let hits = [], act = 0;
    const draw = () => { dd.innerHTML = hits.map((h, k) => `<div role="option" data-k="${k}" class="${k === act ? 'on' : ''}"><b>${esc(h.name)}</b><small>${h.kind === 'city' ? '城市 · ' : ''}${esc(h.sub)}</small></div>`).join(''); dd.hidden = !hits.length; };
    inp.addEventListener('input', () => { hits = search(inp.value); act = 0; draw(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (hits.length) { act = (act + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; draw(); } }
      else if (e.key === 'Enter') { e.preventDefault(); if (hits[act]) guess(hits[act]); }
    });
    dd.addEventListener('click', (e) => { const o = e.target.closest('[data-k]'); if (o) guess(hits[+o.dataset.k]); });
    setTimeout(() => inp.focus(), 50);
  }
  body.querySelector('.gm-share')?.addEventListener('click', async (e) => { const t = shareText(); try { await navigator.clipboard.writeText(t); e.target.textContent = '✅ 已复制'; } catch { window.prompt('复制成绩：', t); } });
  body.querySelector('.gm-show')?.addEventListener('click', () => { APP.closeModal?.(); APP.focusPlace({ kind: 'county', ad: a.adcode, name: a.name }); });
}

// ---------- 城市对决 ----------
let duel = { score: 0, q: null, answered: false };
const DUEL_METRICS = () => [
  { key: 'pop', label: '常住人口', unit: '万人', get: (c) => (c.pop && !c.pop.est ? c.pop.value / 1e4 : null), f: (v) => v.toFixed(v >= 100 ? 0 : 1) },
  { key: 'gdp', label: 'GDP（2025）', unit: '亿元', get: (c) => c.gdp?.value ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'gdppc', label: '人均 GDP', unit: '元', get: (c) => c.gdpPerCap?.value ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'income', label: '居民人均可支配收入', unit: '元', get: (c) => tv('city', 'livelihood.income', c.adcode), f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'college', label: '每 10 万人大学文化程度', unit: '人', get: (c) => tv('city', 'census.collegePer100k', c.adcode), f: (v) => Math.round(v).toLocaleString('zh-CN') },
  ...[['food', '食物产出'], ['production', '生产力产出'], ['science', '科技产出'], ['culture', '文化产出'], ['faith', '信仰产出']].filter(([k]) => noFaith(k)).map(([k, l]) => ({ key: 'y_' + k, label: l, unit: '点', get: (c) => c.yields?.[k] ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') })),
];
function newDuel() {
  const cities = (STORE.layers.civ.cities || []).filter((c) => !NOSTATS.has(c.prov) && c.adcode !== 460300);
  const ms = DUEL_METRICS();
  for (let tries = 0; tries < 200; tries++) {
    const m = ms[Math.floor(Math.random() * ms.length)];
    const a = cities[Math.floor(Math.random() * cities.length)], b = cities[Math.floor(Math.random() * cities.length)];
    if (a === b) continue;
    const va = m.get(a), vb = m.get(b); if (!isN(va) || !isN(vb) || va === vb) continue;
    duel.q = { m, a, b, va, vb }; duel.answered = false; return;
  }
}
function renderDuel() {
  const body = document.querySelector('#game .gm-pane'); if (!body) return;
  if (!duel.q) newDuel();
  const { m, a, b, va, vb } = duel.q, best = LS.get(K_DUEL, 0);
  const card = (c, v, side) => `<button class="gm-city ${duel.answered ? ((side === 'a' ? va > vb : vb > va) ? 'gm-hi' : 'gm-lo') : ''}" data-side="${side}" type="button"${duel.answered ? ' disabled' : ''}><b>${esc(c.name)}</b><small>${esc(c.provName || '')}</small>${duel.answered ? `<span class="v">${esc(m.f(v))} ${esc(m.unit)}</span>` : ''}</button>`;
  body.innerHTML = `
    <div class="gm-sub">哪座城市的 <b>${esc(m.label)}</b> 更高？连对计分，答错重来。</div>
    <div class="gm-duel">${card(a, va, 'a')}<span class="vs">VS</span>${card(b, vb, 'b')}</div>
    <div class="gm-score"><span>本轮 <b>${duel.score}</b></span><span>最高 <b>${best}</b></span></div>
    ${duel.answered ? `<div class="gm-acts"><button class="btn gm-next" type="button">${duel.last ? '下一题 ▶' : '再来一局 ↻'}</button></div>` : ''}
    <div class="gm-note">数据：人口为 2025 年末（不含估算值的城市）；GDP、人均 GDP 为 2025；收入为各市最新公报；大学文化程度为七普 2020；产出为本图合成点数。</div>`;
  body.querySelectorAll('.gm-city').forEach((btn) => btn.onclick = () => {
    if (duel.answered) return; duel.answered = true;
    const ok = btn.dataset.side === 'a' ? va > vb : vb > va; duel.last = ok;
    if (ok) { duel.score++; if (duel.score > best) LS.set(K_DUEL, duel.score); } else duel.score = 0;
    renderDuel();
  });
  body.querySelector('.gm-next')?.addEventListener('click', () => { newDuel(); renderDuel(); });
}

// ---------- 弹窗 ----------
let tab = 'daily';
async function open(which) {
  if (which) tab = which;
  const root = APP.openModal(`<div id="game"><header class="gm-head"><span class="gm-title">🎯 游戏</span><span class="gm-tabs" role="tablist"><button type="button" role="tab" data-tab="daily">每日猜地块</button><button type="button" role="tab" data-tab="duel">城市对决</button></span></header><div class="gm-pane"><div class="gm-loading">正在载入数据…</div></div></div>`);
  root.closest('.modal-card')?.classList.add('gm-card');
  const sync = () => root.querySelectorAll('.gm-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  root.querySelector('.gm-tabs').onclick = (e) => { const b = e.target.closest('button[data-tab]'); if (!b) return; tab = b.dataset.tab; sync(); tab === 'daily' ? renderDaily() : renderDuel(); };
  sync();
  if (!T) { try { T = await STORE.loadTable(); } catch (e) { root.querySelector('.gm-pane').innerHTML = `<div class="gm-loading">数据载入失败：${esc(e.message)}</div>`; return; } }
  if (!cur || cur.date !== todayCN()) loadToday();
  tab === 'daily' ? renderDaily() : renderDuel();
}

export async function install(app) {
  APP = app; STORE = app.store;
  if (!STORE.has('civ')) return;
  if (!document.querySelector('link[data-mod="daily"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/daily.css'; l.dataset.mod = 'daily'; document.head.appendChild(l); }
  app.topButtons('游戏', '每日猜地块 · 城市对决', () => open(), '🎯');
  app.openGame = open;
  // 地址 #game / #game=duel 直接打开（分享给朋友时可用）
  // 启动时的地址先记下（urlstate 随后会改写地址栏）
  const initialHash = location.hash;
  const fromHash = (h) => { const m = /(?:^#|&)game(?:=(daily|duel))?(?:&|$)/.exec(h ?? location.hash); if (m) open(m[1] || 'daily'); };
  window.addEventListener('hashchange', () => fromHash()); setTimeout(() => fromHash(initialHash), 1200);
}
// 测试 / 调试用：给定日期的题目（不改变本机战绩）
export function puzzleFor(date) { const P = pool(); const ans = P[fnv1a('chinacivmap:' + date) % P.length]; return { no: puzzleNo(date), name: ans.name, adcode: ans.adcode, clues: T ? clues(ans) : null }; }
