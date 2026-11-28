// 🎯 沉浸式地图游戏中心（daily.js）—— 不挡住主地图的左侧战术游乐台 + 主地图实时矢量联动
//   1. 每日猜地块（地图联动增强）：猜县或城市，主地图实时标出热冷图钉、方向弧线与答案揭晓
//   2. 地图盲猜（GeoGuessr 5 轮神州寻踪）：隐藏地名，看 6 条真实数据线索直接在六边形地图上落针猜位置，按误差计 0–5000 分
//   3. 巅峰对决（悬念智能匹配 + 地图连线）：城市对决 / 省域对决 / 奇观寻址三合一
//   4. 开局选址大师（Settler Challenge）：复用 app.settler 引擎，在圈定真实区域内亲手点一格立城，与理论第一宝地 PK 打分
//   5. 神州图鉴（直通 app.atlas，随时查阅探索足迹与荣誉勋章）
import { noFaith } from './prefs.js';
import { project, unproject } from './proj.js';

let APP = null, STORE = null, MAP = null, T = null;
const NOSTATS = new Set([710000, 810000, 820000]);
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isN = (v) => typeof v === 'number' && isFinite(v);
const LS = { get: (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } } };
const K_STATS = 'chinaciv.daily.stats.v1', K_TODAY = 'chinaciv.daily.today.v1', K_DUEL = 'chinaciv.duel.best.v1', K_GEO = 'chinaciv.geo.best.v1', K_SET = 'chinaciv.settler.best.v1';
const SITE = 'https://chinaciv.chengyu.dev';

// ---------- 日期与种子 ----------
const todayCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const EPOCH = Date.UTC(2026, 10, 28);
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
function places() {
  if (PLACES) return PLACES;
  const py = STORE.grid.py || {};
  const cityPt = new Map((STORE.layers.civ?.cities || []).map((c) => [c.adcode, c]));
  const out = [];
  for (const c of STORE.counties) if (!NOSTATS.has(c.prov) && isFinite(c.lon)) out.push({ kind: 'county', ad: c.adcode, name: c.name, sub: [STORE.cityName(c.city), STORE.provName(c.prov)].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '), lon: c.lon, lat: c.lat, py: py.county?.[c.idx] || '' });
  for (const [ad, c] of Object.entries(STORE.grid.cities)) {
    const p = cityPt.get(+ad); if (!p || !isFinite(p.lon) || NOSTATS.has(p.prov)) continue;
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
const bucket = (v, steps, f) => { for (let k = 0; k < steps.length; k++) if (v < steps[k]) return k === 0 ? `不到 ${f(steps[0])}` : `${f(steps[k - 1])}–${f(steps[k])}`; return `${f(steps[steps.length - 1])} 以上`; };
const REL = { hills: '丘陵', mountains: '山地' };
function clues(c) {
  const H = STORE.layers.civ.hex, hexes = STORE.hexesOfCounty.get(c.adcode) || [];
  const count = (arr, f = (x) => x) => { const m = new Map(); for (const i of hexes) { const v = f(arr?.[i]); if (v) m.set(v, (m.get(v) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const TH = STORE.layers.terrain?.hex || {};
  const LC = [['lcCrop', '耕地'], ['lcTree', '林地'], ['lcGrass', '草地'], ['lcShrub', '灌丛'], ['lcBare', '裸地/荒漠'], ['lcSnow', '冰雪'], ['lcWater', '水域'], ['lcWetland', '湿地'], ['lcBuilt', '城镇建成区']];
  const lcAvg = LC.map(([k, n]) => [n, hexes.reduce((s, i) => s + (TH[k]?.[i] || 0), 0) / Math.max(1, hexes.length)]).sort((a, b) => b[1] - a[1]);
  const rel = count(H.relief, (r) => REL[r]);
  const elev = hexes.reduce((s, i) => s + (TH.elevMean?.[i] || 0), 0) / Math.max(1, hexes.length);
  const terTxt = `${lcAvg[0][1] > 0 ? `${lcAvg[0][0]}（约 ${Math.round(lcAvg[0][1] * 100)}%）` : '未知地表'}，${rel[0] && rel[0][1] >= hexes.length * 0.3 ? rel[0][0] : '地势平坦'}，海拔约 ${elev >= 1000 ? (Math.round(elev / 100) * 100).toLocaleString('zh-CN') : Math.round(elev / 10) * 10} 米`;
  const pop = tv('county', 'population.pop2025', c.adcode), gdp = tv('county', 'economy.gdp2025', c.adcode);
  const s2 = tv('county', 'economy.secondaryShare', c.adcode), s3 = tv('county', 'economy.tertiaryShare', c.adcode);
  let ind;
  if (isN(s2) && isN(s3)) { const s1 = Math.max(0, 100 - s2 - s3); const top = [['第一产业（农林牧渔）', s1], ['第二产业（工业、建筑）', s2], ['第三产业（服务业）', s3]].sort((a, b) => b[1] - a[1])[0]; ind = `${top[0]}占 GDP 约 ${Math.round(top[1])}%`; }
  else { const e2 = tv('county', 'census.secondaryShare', c.adcode), e3 = tv('county', 'census.tertiaryShare', c.adcode), e1 = tv('county', 'census.primaryShare', c.adcode); const top = [['农林牧渔', e1], ['工业、建筑', e2], ['服务业', e3]].filter(([, v]) => isN(v)).sort((a, b) => b[1] - a[1])[0]; ind = top ? `就业以${top[0]}为主（约 ${Math.round(top[1])}%，七普）` : '暂无产业结构数据'; }
  let feat = null;
  const W = (STORE.layers.civ.wonders || []).filter((w) => hexes.includes(w.hex));
  if (W.length) feat = `境内有奇观「${W[0].name}」`;
  if (!feat) { const R = STORE.layers.civ.resources || {}; const rs = count(H.resource, (r) => (r && R[r] && R[r].class !== 'bonus' ? R[r].label : null)); if (rs.length) feat = `境内有资源「${rs[0][0]}」（${rs[0][1]} 格）`; }
  if (!feat) { const rv = STORE.layers.terrain?.hex?.riverName; const rn = rv ? count(rv) : []; if (rn.length) feat = `有「${rn[0][0]}」流经`; }
  if (!feat) feat = hexes.some((i) => H.terrain?.[i] === 'coast') ? '沿海' : '不靠海';
  return [
    ['⛰️', '地形', `地表以${terTxt}`],
    ['🧭', '所在大区', REGION(c.prov)],
    ['👥', '人口量级', bucket(pop, [1e5, 3e5, 6e5, 1e6, 2e6], (v) => (v >= 1e4 ? v / 1e4 + ' 万' : v)) + '（2025 估计）'],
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
const pinCol = (km, win) => (win ? '#63cf6c' : km < 100 ? '#f0d658' : km < 300 ? '#f09448' : km < 800 ? '#e05848' : '#788496');

// ======================================================================
// 玩法 1：每日猜地块（地图矢量联动）
// ======================================================================
let cur = null;
function loadToday() {
  const date = todayCN(), P = pool(); const ans = P[fnv1a('chinacivmap:' + date) % P.length];
  const saved = LS.get(K_TODAY, null);
  cur = { date, no: puzzleNo(date), ans, clues: clues(ans), guesses: [], done: false, win: false };
  if (saved?.date === date && saved.ans === ans.adcode) {
    // 补全经纬度供地图标注
    const plMap = new Map(places().map((p) => [p.kind + ':' + p.ad, p]));
    const gs = (saved.guesses || []).map((g) => {
      if (g.lon != null) return g;
      const p = plMap.get(g.kind + ':' + g.ad);
      return p ? { ...g, lon: p.lon, lat: p.lat } : g;
    });
    Object.assign(cur, { guesses: gs, done: !!saved.done, win: !!saved.win });
  }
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
      st.streak = st.lastWin === y ? st.streak + 1 : 1;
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
  cur.guesses.push({ ad: p.ad, kind: p.kind, name: p.name, lon: p.lon, lat: p.lat, km, dir: win ? '🎯' : arrow(p, a), win });
  if (win) finish(true); else if (cur.guesses.length >= 6) finish(false); else saveToday();
  renderPane();
  MAP?.requestFrame();
}
function shareText() {
  const st = LS.get(K_STATS, {});
  return `中华文明地图 · 每日猜地块 #${cur.no} ${cur.win ? cur.guesses.length : 'X'}/6\n${cur.guesses.map(square).join('')}\n${cur.guesses.map((g) => (g.win ? '🎯' : g.km + 'km' + g.dir)).join(' ')}\n${st.streak ? `🔥 连胜 ${st.streak}\n` : ''}${SITE}`;
}
function renderDaily(body) {
  const nShown = cur.done ? 6 : Math.min(6, cur.guesses.length + 1);
  const st = LS.get(K_STATS, { played: 0, wins: 0, streak: 0, maxStreak: 0, dist: [0, 0, 0, 0, 0, 0] });
  const a = cur.ans;
  body.innerHTML = `
    <div class="gm-sub">#${cur.no} · ${cur.date} · 全国同题。每次猜测都会在右侧大地图上实时落点标距！</div>
    <ol class="gm-clues">${cur.clues.map(([ic, k, v], i) => `<li class="${i < nShown ? 'on' : ''}"><span class="ic">${ic}</span><b>${k}</b><span>${i < nShown ? esc(v) : `猜错 ${i} 次后解锁`}</span></li>`).join('')}</ol>
    <div class="gm-guesses">${Array.from({ length: 6 }, (_, k) => { const g = cur.guesses[k]; return g ? `<div class="gm-g ${g.win ? 'win' : ''}"><span class="sq">${square(g)}</span><span class="nm">${esc(g.name)}${g.kind === 'city' ? '<small>城市</small>' : ''}</span><span class="km">${g.win ? '猜中！' : g.km.toLocaleString('zh-CN') + ' km'}</span><span class="dir">${g.dir}</span></div>` : `<div class="gm-g empty"><span class="sq">▫️</span><span class="nm">第 ${k + 1} 次</span></div>`; }).join('')}</div>
    ${cur.done ? `
      <div class="gm-result ${cur.win ? 'win' : ''}">${cur.win ? `🎉 ${cur.guesses.length} 次猜中` : '今天没猜中'}：<b>${esc(a.name)}</b>（${esc(STORE.cityName(a.city))} · ${esc(STORE.provName(a.prov))}）</div>
      <div class="gm-acts"><button class="btn gm-share" type="button">📋 复制成绩</button><button class="btn gm-show" type="button">🗺️ 飞往揭晓</button></div>
      <div class="gm-stats"><span>已玩 <b>${st.played}</b></span><span>胜率 <b>${st.played ? Math.round(st.wins / st.played * 100) : 0}%</b></span><span>连胜 <b>${st.streak}</b></span><span>最长 <b>${st.maxStreak}</b></span></div>` : `
      <div class="gm-input"><input type="search" class="gm-q" placeholder="输入县 / 区 / 城市（支持拼音，如 bj、kunshan）" autocomplete="off" aria-label="猜一个县或城市"><div class="gm-dd" role="listbox"></div></div>`}
    <details class="gm-how"><summary>规则与数据说明</summary><p>方块：🟩 猜中，🟨 100 km 内，🟧 300 km 内，🟥 800 km 内，⬛ 更远。线索全部来自真实公开数据（${REGION_NOTE}）。</p></details>`;
  const inp = $('.gm-q', body), dd = $('.gm-dd', body);
  if (inp) {
    let hits = [], act = 0;
    const draw = () => { dd.innerHTML = hits.map((h, k) => `<div role="option" data-k="${k}" class="${k === act ? 'on' : ''}"><b>${esc(h.name)}</b><small>${h.kind === 'city' ? '城市 · ' : ''}${esc(h.sub)}</small></div>`).join(''); dd.hidden = !hits.length; };
    inp.addEventListener('input', () => { hits = search(inp.value); act = 0; draw(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (hits.length) { act = (act + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; draw(); } }
      else if (e.key === 'Enter') { e.preventDefault(); if (hits[act]) guess(hits[act]); }
    });
    dd.addEventListener('click', (e) => { const o = e.target.closest('[data-k]'); if (o) guess(hits[+o.dataset.k]); });
  }
  $('.gm-share', body)?.addEventListener('click', async (e) => { const t = shareText(); try { await navigator.clipboard.writeText(t); e.target.textContent = '✅ 已复制'; } catch { window.prompt('复制成绩：', t); } });
  $('.gm-show', body)?.addEventListener('click', () => { const hs = STORE.hexesOfCounty.get(a.adcode); if (hs?.length) APP.flyTo?.({ hexes: hs, zoomPx: 32 }); });
}

// ======================================================================
// 玩法 2：地图盲猜（GeoGuessr 模式 · 5 轮神州寻踪）
// ======================================================================
let geo = null; // { round, totalScore, rounds: [{ans, clues, pickHex, pickLon, pickLat, km, pts, locked}], done }
function startGeo() {
  const P = pool();
  const picked = [];
  const used = new Set();
  while (picked.length < 5 && used.size < P.length) {
    const c = P[Math.floor(Math.random() * P.length)];
    if (used.has(c.adcode)) continue;
    used.add(c.adcode);
    picked.push({ ans: c, clues: clues(c), pickHex: -1, pickLon: null, pickLat: null, km: null, pts: 0, locked: false });
  }
  geo = { round: 0, totalScore: 0, rounds: picked, done: false };
  APP.banners?.setBlind?.(true);
  MAP.home();
  renderPane();
  MAP.redraw();
}

function lockGeoPin() {
  if (!geo || geo.done) return;
  const r = geo.rounds[geo.round];
  if (!r || r.locked || r.pickHex < 0) return;
  const km = Math.round(distKm({ lon: r.pickLon, lat: r.pickLat }, r.ans));
  const pts = km <= 25 ? 5000 : Math.round(5000 * Math.exp(-km / 420));
  r.km = km; r.pts = pts; r.locked = true;
  geo.totalScore += pts;
  APP.banners?.setBlind?.(false);
  APP.atlas?.recordGeoScore?.(pts);
  if (geo.round === geo.rounds.length - 1) {
    geo.done = true;
    const best = LS.get(K_GEO, 0);
    if (geo.totalScore > best) LS.set(K_GEO, geo.totalScore);
  }
  // 飞去框住猜测点与真实点
  const ansHex = (STORE.hexesOfCounty.get(r.ans.adcode) || [])[0];
  if (ansHex >= 0) APP.flyTo?.({ hexes: [r.pickHex, ansHex], ms: 650 });
  renderPane();
  MAP.requestFrame();
}

function nextGeoRound() {
  if (!geo || geo.done) return;
  geo.round++;
  APP.banners?.setBlind?.(true);
  MAP.home();
  renderPane();
  MAP.redraw();
}

function renderGeo(body) {
  if (!geo) { startGeo(); return; }
  const r = geo.rounds[geo.round], best = LS.get(K_GEO, 0);
  const titleRank = (sc) => (sc >= 21000 ? '🐉 舆图圣手' : sc >= 16500 ? '🧭 神州地理通' : sc >= 11500 ? '⛰️ 山川行者' : '🌱 初出茅庐');
  body.innerHTML = `
    <div class="gm-geo-bar">
      <span>第 <b>${geo.round + 1} / ${geo.rounds.length}</b> 轮</span>
      <span>总分 <b>${geo.totalScore.toLocaleString('zh-CN')}</b></span>
      <span>最高 <b>${best.toLocaleString('zh-CN')}</b></span>
    </div>
    <div class="gm-sub">${r.locked ? '揭晓位置！主地图已画出你的落针与真实县域的误差连线。' : '地名已隐去！细读下方 6 条真实数据线索，<b>直接在右侧中国六边形地图上点击一格落针</b>。'}</div>
    <ol class="gm-clues">${r.clues.map(([ic, k, v]) => `<li class="on"><span class="ic">${ic}</span><b>${k}</b><span>${esc(v)}</span></li>`).join('')}</ol>
    ${r.locked ? `
      <div class="gm-result ${r.pts >= 3500 ? 'win' : ''}">真实位置：<b>${esc(r.ans.name)}</b>（${esc(STORE.cityName(r.ans.city))} · ${esc(STORE.provName(r.ans.prov))}）<br>误差 <b>${r.km.toLocaleString('zh-CN')} km</b> · 本轮得 <b>+${r.pts.toLocaleString('zh-CN')}</b> / 5,000 分</div>
      ${geo.done ? `<div class="gm-geo-end">🏆 五轮总分 <b>${geo.totalScore.toLocaleString('zh-CN')} / 25,000</b> · 称号：<b>${titleRank(geo.totalScore)}</b></div>
        <div class="gm-acts"><button type="button" class="btn gm-geo-share">📋 复制战绩</button><button type="button" class="btn gm-geo-new">再来 5 轮 ↻</button></div>`
        : `<div class="gm-acts"><button type="button" class="btn gm-geo-next">下一轮 ▶</button></div>`}
    ` : `
      <div class="gm-pin-st">${r.pickHex >= 0 ? '📍 已在地图插针（可继续点击微调位置）' : '👆 请在右侧大地图任意陆地格上点击落针…'}</div>
      <div class="gm-acts"><button type="button" class="btn gm-geo-lock" ${r.pickHex < 0 ? 'disabled' : ''}>🎯 确认落针</button><button type="button" class="btn gm-geo-new">换一组题</button></div>
    `}`;
  $('.gm-geo-lock', body)?.addEventListener('click', lockGeoPin);
  $('.gm-geo-next', body)?.addEventListener('click', nextGeoRound);
  $('.gm-geo-new', body)?.addEventListener('click', startGeo);
  $('.gm-geo-share', body)?.addEventListener('click', async (e) => {
    const t = `中华文明地图 · 地图盲猜 5 轮总分 ${geo.totalScore.toLocaleString('zh-CN')}/25,000（${titleRank(geo.totalScore)}）\n${geo.rounds.map((x) => `${x.km}km(+${x.pts})`).join(' · ')}\n${SITE}#game=geo`;
    try { await navigator.clipboard.writeText(t); e.target.textContent = '✅ 已复制'; } catch { window.prompt('复制战绩：', t); }
  });
}

// ======================================================================
// 玩法 3：巅峰对决（城市悬念版 / 省域对决 / 奇观寻址 + 地图连线）
// ======================================================================
let duel = { mode: 'city', score: 0, q: null, answered: false, last: false };
const CITY_METRICS = () => [
  { key: 'pop', label: '常住人口', unit: '万人', get: (c) => (c.pop && !c.pop.est ? c.pop.value / 1e4 : null), f: (v) => v.toFixed(v >= 100 ? 0 : 1) },
  { key: 'gdp', label: 'GDP（2025）', unit: '亿元', get: (c) => c.gdp?.value ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'gdppc', label: '人均 GDP', unit: '元', get: (c) => c.gdpPerCap?.value ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'income', label: '人均可支配收入', unit: '元', get: (c) => tv('city', 'livelihood.income', c.adcode), f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'college', label: '每 10 万人大学学历', unit: '人', get: (c) => tv('city', 'census.collegePer100k', c.adcode), f: (v) => Math.round(v).toLocaleString('zh-CN') },
  ...[['food', '食物产出'], ['production', '生产力产出'], ['science', '科技产出'], ['culture', '文化产出']].map(([k, l]) => ({ key: 'y_' + k, label: l, unit: '点', get: (c) => c.yields?.[k] ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') })),
];
const PROV_METRICS = () => [
  { key: 'pop', label: '常住人口', unit: '万人', get: (p) => (p.pop?.value ? p.pop.value / 1e4 : null), f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'gdp', label: 'GDP（2025）', unit: '亿元', get: (p) => p.gdp?.value ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'income', label: '人均可支配收入', unit: '元', get: (p) => tv('province', 'livelihood.income2025', p.adcode) ?? tv('province', 'livelihood.income2024', p.adcode), f: (v) => Math.round(v).toLocaleString('zh-CN') },
  { key: 'life', label: '预期寿命', unit: '岁', get: (p) => tv('province', 'livelihood.lifeExp2019', p.adcode), f: (v) => v.toFixed(1) },
  ...[['food', '食物产出'], ['production', '生产力产出'], ['science', '科技产出'], ['culture', '文化产出']].map(([k, l]) => ({ key: 'y_' + k, label: l, unit: '点', get: (p) => p.yields?.[k] ?? null, f: (v) => Math.round(v).toLocaleString('zh-CN') })),
];

function newDuel() {
  duel.answered = false;
  if (duel.mode === 'wonder') {
    const ws = (STORE.layers.civ?.wonders || []).filter((w) => w.hex >= 0 && STORE.countyOfHex(w.hex));
    const provs = (STORE.layers.civ?.provinces || []).filter((p) => !NOSTATS.has(p.adcode));
    const w = ws[Math.floor(Math.random() * ws.length)];
    const ansProv = STORE.countyOfHex(w.hex).prov;
    const ansName = STORE.provName(ansProv);
    const opts = [{ ad: ansProv, name: ansName }];
    while (opts.length < 4) {
      const p = provs[Math.floor(Math.random() * provs.length)];
      if (!opts.some((o) => o.ad === p.adcode)) opts.push({ ad: p.adcode, name: p.name });
    }
    opts.sort(() => Math.random() - 0.5);
    duel.q = { kind: 'wonder', w, ansProv, opts, pick: null };
    MAP?.requestFrame();
    return;
  }
  const isProv = duel.mode === 'prov';
  const items = isProv
    ? (STORE.layers.civ?.provinces || []).filter((p) => !NOSTATS.has(p.adcode))
    : (STORE.layers.civ?.cities || []).filter((c) => !NOSTATS.has(c.prov) && c.adcode !== 460300 && (c.pop?.value || 0) >= 1.5e6);
  const ms = isProv ? PROV_METRICS() : CITY_METRICS();
  // 智能悬念匹配：前 120 次优先抽比值在 1.04–1.85 之间的焦灼对手，悬念拉满！
  for (let tries = 0; tries < 220; tries++) {
    const m = ms[Math.floor(Math.random() * ms.length)];
    const a = items[Math.floor(Math.random() * items.length)], b = items[Math.floor(Math.random() * items.length)];
    if (a === b) continue;
    const va = m.get(a), vb = m.get(b);
    if (!isN(va) || !isN(vb) || va === vb || va <= 0 || vb <= 0) continue;
    const ratio = Math.max(va, vb) / Math.min(va, vb);
    if (tries < 140 && (ratio > 1.85 || ratio < 1.03)) continue;
    duel.q = { kind: duel.mode, m, a, b, va, vb };
    MAP?.requestFrame();
    return;
  }
}

function renderDuel(body) {
  if (!duel.q || duel.q.kind !== duel.mode) newDuel();
  const best = LS.get(K_DUEL, 0);
  const subTabs = `<div class="gm-subtabs">${[['city', '🏙 城市焦灼对决'], ['prov', '🗺 省域对决'], ['wonder', '🏯 奇观归属猜谜']].map(([k, l]) => `<button type="button" data-dm="${k}" class="${duel.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (duel.q.kind === 'wonder') {
    const { w, ansProv, opts, pick } = duel.q;
    body.innerHTML = `${subTabs}
      <div class="gm-wcard"><small>奇观归属猜谜</small><h3>★ ${esc(w.name)}</h3><p>${esc(w.rule || '')}${w.metric && w.value ? ` · ${esc(w.metric)} ${w.value}${esc(w.unit || '')}` : ''}</p></div>
      <div class="gm-wopts">${opts.map((o) => {
        const cls = duel.answered ? (o.ad === ansProv ? 'gm-hi' : o.ad === pick ? 'gm-bad' : 'gm-lo') : '';
        return `<button type="button" class="gm-wopt ${cls}" data-wad="${o.ad}" ${duel.answered ? 'disabled' : ''}>${esc(o.name)}</button>`;
      }).join('')}</div>
      <div class="gm-score"><span>连胜 <b>${duel.score}</b></span><span>最高 <b>${best}</b></span></div>
      ${duel.answered ? `<div class="gm-acts"><button class="btn gm-next" type="button">${duel.last ? '下一题 ▶' : '再来一局 ↻'}</button></div>` : ''}`;
    body.querySelectorAll('[data-dm]').forEach((b) => b.onclick = () => { duel.mode = b.dataset.dm; newDuel(); renderPane(); });
    body.querySelectorAll('[data-wad]').forEach((btn) => btn.onclick = () => {
      if (duel.answered) return; duel.answered = true; duel.q.pick = +btn.dataset.wad;
      const ok = duel.q.pick === ansProv; duel.last = ok;
      if (ok) { duel.score++; if (duel.score > best) LS.set(K_DUEL, duel.score); } else duel.score = 0;
      if (w.hex >= 0) APP.flyTo?.({ hexes: [w.hex], zoomPx: 34 });
      renderPane(); MAP.requestFrame();
    });
    $('.gm-next', body)?.addEventListener('click', () => { newDuel(); renderPane(); });
    return;
  }

  const { m, a, b, va, vb } = duel.q;
  const card = (x, v, side) => `<button class="gm-city ${duel.answered ? ((side === 'a' ? va > vb : vb > va) ? 'gm-hi' : 'gm-lo') : ''}" data-side="${side}" type="button"${duel.answered ? ' disabled' : ''}><b>${esc(x.name)}</b><small>${esc(x.provName || (duel.mode === 'prov' ? '省级单位' : ''))}</small>${duel.answered ? `<span class="v">${esc(m.f(v))} ${esc(m.unit)}</span>` : ''}</button>`;
  body.innerHTML = `${subTabs}
    <div class="gm-sub">哪一方的 <b>${esc(m.label)}</b> 更高？（已启用悬念匹配，主地图实时标出双城位置）</div>
    <div class="gm-duel">${card(a, va, 'a')}<span class="vs">VS</span>${card(b, vb, 'b')}</div>
    <div class="gm-score"><span>本轮连胜 <b>${duel.score}</b></span><span>最高 <b>${best}</b></span></div>
    ${duel.answered ? `<div class="gm-acts"><button class="btn gm-next" type="button">${duel.last ? '下一题 ▶' : '再来一局 ↻'}</button></div>` : ''}`;
  body.querySelectorAll('[data-dm]').forEach((btn) => btn.onclick = () => { duel.mode = btn.dataset.dm; newDuel(); renderPane(); });
  body.querySelectorAll('.gm-city').forEach((btn) => btn.onclick = () => {
    if (duel.answered) return; duel.answered = true;
    const ok = btn.dataset.side === 'a' ? va > vb : vb > va; duel.last = ok;
    if (ok) { duel.score++; if (duel.score > best) LS.set(K_DUEL, duel.score); } else duel.score = 0;
    renderPane(); MAP.requestFrame();
  });
  $('.gm-next', body)?.addEventListener('click', () => { newDuel(); renderPane(); });
}

// ======================================================================
// 玩法 4：开局选址大师（Settler Challenge）
// ======================================================================
let settlerG = null; // { zoneHexes: Set, zoneList: [], centerHex, bestHex, bestEv, pickHex, pickEv, locked, streak, regionName }
function startSettlerRound() {
  if (!APP.settler) return;
  const g = STORE.grid, P = pool();
  // 随机挑一个有意思的大陆陆地格，取半径 5 环（约 91 格，~50,000 km²）作为挑战区
  for (let tries = 0; tries < 80; tries++) {
    const c = P[Math.floor(Math.random() * P.length)];
    const hs = STORE.hexesOfCounty.get(c.adcode);
    if (!hs?.length) continue;
    const center = hs[0];
    const zone = APP.settler.ringHexes(center, 4).filter((i) => g.county[i] >= 0 && !APP.tiles?.isWater?.(i));
    if (zone.length < 36) continue;
    let bestHex = -1, bestEv = null, minS = 999, maxS = 0;
    for (const i of zone) {
      const ev = APP.settler.evaluateHex(i); if (!ev) continue;
      if (ev.score < minS) minS = ev.score;
      if (ev.score > maxS) { maxS = ev.score; bestHex = i; bestEv = ev; }
    }
    if (!bestEv || maxS - minS < 18) continue; // 确保区域内有明显地利优劣差异，选址才有策略感
    const prevStreak = settlerG?.streak || 0;
    settlerG = {
      zoneHexes: new Set(zone), zoneList: zone, centerHex: center,
      bestHex, bestEv, pickHex: -1, pickEv: null, locked: false,
      streak: prevStreak, regionName: `${STORE.provName(c.prov)} · ${STORE.cityName(c.city) || c.name}一带`,
    };
    APP.banners?.setBlind?.(false);
    MAP.highlight = settlerG.zoneHexes;
    MAP.redraw();
    APP.flyTo?.({ hexes: zone, ms: 720 });
    renderPane();
    return;
  }
}

function lockSettlerPick() {
  if (!settlerG || settlerG.locked || settlerG.pickHex < 0) return;
  settlerG.pickEv = APP.settler.evaluateHex(settlerG.pickHex);
  settlerG.locked = true;
  const ratio = settlerG.pickEv.score / Math.max(1, settlerG.bestEv.score);
  if (ratio >= 0.88) {
    settlerG.streak++;
    const best = LS.get(K_SET, 0);
    if (settlerG.streak > best) LS.set(K_SET, settlerG.streak);
  } else settlerG.streak = 0;
  APP.atlas?.recordSettlerRatio?.(ratio);
  renderPane();
  MAP.requestFrame();
}

function renderSettler(body) {
  if (!settlerG) { startSettlerRound(); return; }
  const s = settlerG, bestStreak = LS.get(K_SET, 0);
  const pickC = s.pickHex >= 0 ? STORE.countyOfHex(s.pickHex) : null;
  const bestC = STORE.countyOfHex(s.bestHex);
  const ratio = s.locked ? Math.round((s.pickEv.score / Math.max(1, s.bestEv.score)) * 100) : 0;
  body.innerHTML = `
    <div class="gm-geo-bar">
      <span>区域：<b>${esc(s.regionName)}</b></span>
      <span>连胜 <b>${s.streak}</b> · 最高 <b>${bestStreak}</b></span>
    </div>
    <div class="gm-sub">${s.locked ? '开城结算完成！金色皇冠为本区理论第一宝地，蓝色光环为你所立新都的 2 环工作区。' : '像玩《文明》开局一样审视右侧高亮圈内的<b>河流、耕地、矿产、山脉与海岸</b>，直接在高亮区域内点击一格作为你的「立城点」！'}</div>
    ${s.locked ? `
      <div class="gm-result ${ratio >= 88 ? 'win' : ''}">
        你的立城点：<b>${esc(pickC?.name || '#' + s.pickHex)}</b> · <b>${s.pickEv.score} 分（${s.pickEv.grade.code} · ${s.pickEv.grade.label}）</b><br>
        理论最优格：<b>${esc(bestC?.name || '#' + s.bestHex)}</b> · <b>${s.bestEv.score} 分（${s.bestEv.grade.code}）</b> · 慧眼匹配度 <b>${ratio}%</b>${ratio >= 88 ? ' 🎉 达标连胜！' : '（≥88% 记为达标）'}
      </div>
      <div class="gm-set-cmp">
        <div><span>💧 水源</span><b>${s.pickEv.breakdown.water}</b> <small>vs 最优 ${s.bestEv.breakdown.water}</small></div>
        <div><span>⛰ 宜居</span><b>${s.pickEv.breakdown.terrain}</b> <small>vs ${s.bestEv.breakdown.terrain}</small></div>
        <div><span>🌾 粮仓</span><b>${s.pickEv.breakdown.food}</b> <small>vs ${s.bestEv.breakdown.food}</small></div>
        <div><span>⛏ 资源</span><b>${s.pickEv.breakdown.resource}</b> <small>vs ${s.bestEv.breakdown.resource}</small></div>
        <div><span>🏛 最强城区</span><b>${s.pickEv.bestDistrict.icon}${esc(s.pickEv.bestDistrict.name)} +${s.pickEv.bestDistrict.bonus}</b></div>
      </div>
      <div class="gm-acts"><button type="button" class="btn gm-set-next">下一片领土 ▶</button></div>
    ` : `
      <div class="gm-pin-st">${s.pickHex >= 0 ? `🏰 已暂定在 <b>${esc(pickC?.name || '该格')}</b> 立城（可点别格重新斟酌）` : '👆 请在地图高亮圈内点击任意陆地格预览 2 环工作范围…'}</div>
      <div class="gm-acts"><button type="button" class="btn gm-set-lock" ${s.pickHex < 0 ? 'disabled' : ''}>🏰 确认在此立城</button><button type="button" class="btn gm-set-next">换一片区域</button></div>
    `}`;
  $('.gm-set-lock', body)?.addEventListener('click', lockSettlerPick);
  $('.gm-set-next', body)?.addEventListener('click', startSettlerRound);
}

// ======================================================================
// 地图实时矢量叠加层（所有游戏共用）
// ======================================================================
function drawGameOverlay(ctx, map) {
  if (!isOpen) return;
  const k = map.k, ox = map.ox, oy = map.oy;
  const ll2s = (lon, lat) => { const [wx, wy] = project(lon, lat); return [(wx - ox) * k, (wy - oy) * k]; };
  ctx.save();

  // 1) 每日猜地块：标出每次猜测的热冷点 + 揭晓连线
  if (tab === 'daily' && cur) {
    const [ax, ay] = ll2s(cur.ans.lon, cur.ans.lat);
    for (const g of cur.guesses) {
      if (g.lon == null) continue;
      const [gx, gy] = ll2s(g.lon, g.lat);
      const col = pinCol(g.km, g.win);
      if (cur.done && !g.win) {
        ctx.strokeStyle = 'rgba(236,208,142,0.45)'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(ax, ay); ctx.stroke(); ctx.setLineDash([]);
      }
      drawDot(ctx, gx, gy, col, g.win ? `🎯 ${g.name}` : `${g.name} · ${g.km}km ${g.dir}`);
    }
    if (cur.done) drawDot(ctx, ax, ay, '#63cf6c', `★ 答案：${cur.ans.name}`, 10);
  }

  // 2) 地图盲猜：落针 + 揭晓误差连线
  if (tab === 'geo' && geo) {
    const r = geo.rounds[geo.round];
    if (r?.pickHex >= 0) {
      const [px, py] = map.w2s(map.cx[r.pickHex], map.cy[r.pickHex]);
      if (r.locked) {
        const [ax, ay] = ll2s(r.ans.lon, r.ans.lat);
        ctx.strokeStyle = 'rgba(255,220,120,0.88)'; ctx.lineWidth = 2.4; ctx.setLineDash([7, 5]);
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(ax, ay); ctx.stroke(); ctx.setLineDash([]);
        drawDot(ctx, ax, ay, '#63cf6c', `★ ${r.ans.name}（误差 ${r.km}km）`, 9);
      }
      drawDot(ctx, px, py, '#e8684a', r.locked ? '你的落针' : '📍 待确认落针', 8);
    }
  }

  // 3) 巅峰对决：双城高亮弧线
  if (tab === 'duel' && duel.q) {
    if (duel.q.kind === 'city' && duel.q.a?.lon != null && duel.q.b?.lon != null) {
      const [ax, ay] = ll2s(duel.q.a.lon, duel.q.a.lat);
      const [bx, by] = ll2s(duel.q.b.lon, duel.q.b.lat);
      const mx = (ax + bx) / 2, my = (ay + by) / 2 - Math.min(90, Math.hypot(bx - ax, by - ay) * 0.22);
      ctx.strokeStyle = 'rgba(242,201,76,0.75)'; ctx.lineWidth = 2.2; ctx.setLineDash([7, 4]);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(mx, my, bx, by); ctx.stroke(); ctx.setLineDash([]);
      drawDot(ctx, ax, ay, '#4fa3e0', duel.q.a.name, 8);
      drawDot(ctx, bx, by, '#e07a4c', duel.q.b.name, 8);
    } else if (duel.q.kind === 'wonder' && duel.answered && duel.q.w?.lon != null) {
      const [wx, wy] = ll2s(duel.q.w.lon, duel.q.w.lat);
      drawDot(ctx, wx, wy, '#f2c94c', `★ ${duel.q.w.name}`, 10);
    }
  }

  // 4) 开局选址大师：预览/锁定 2 环 19 格 + 最优皇冠
  if (tab === 'settler' && settlerG) {
    const s = settlerG;
    if (s.pickHex >= 0) {
      const ring = APP.settler.ringHexes(s.pickHex, 2);
      ctx.fillStyle = 'rgba(79,163,224,0.22)'; ctx.strokeStyle = '#7cd0ff'; ctx.lineWidth = 1.6;
      ctx.beginPath(); for (const i of ring) map.hexPath(ctx, i, 0.98); ctx.fill(); ctx.stroke();
      const [px, py] = map.w2s(map.cx[s.pickHex], map.cy[s.pickHex]);
      drawDot(ctx, px, py, '#4fa3e0', s.locked ? `🏰 你的新都 (${s.pickEv.score}分)` : '🏰 拟立新都', 9);
    }
    if (s.locked && s.bestHex >= 0) {
      const [bx, by] = map.w2s(map.cx[s.bestHex], map.cy[s.bestHex]);
      drawDot(ctx, bx, by, '#f2c94c', `👑 理论最优 (${s.bestEv.score}分)`, 10);
    }
  }
  ctx.restore();
}

function drawDot(ctx, x, y, col, label, r = 7) {
  ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2); ctx.fillStyle = col; ctx.globalAlpha = 0.25; ctx.fill(); ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#0e1620'; ctx.stroke();
  if (label) {
    ctx.font = '600 11.5px "Noto Serif SC", serif';
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(10,16,24,0.92)'; ctx.strokeStyle = 'rgba(236,208,142,0.8)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - w / 2, y - r - 23, w, 18, 4) : ctx.rect(x - w / 2, y - r - 23, w, 18); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#f5e4b4'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, x, y - r - 13.5);
  }
}

// ======================================================================
// 左侧悬浮战术游戏台（不挡地图）
// ======================================================================
let root = null, isOpen = false, tab = 'daily';

function buildDock() {
  root = document.createElement('aside');
  root.id = 'game-dock'; root.className = 'panel hidden';
  root.setAttribute('aria-label', '地图玩法中心');
  root.innerHTML = `<header class="gm-head">
      <span class="gm-title">🎯 神州玩法</span>
      <button type="button" class="icon-btn gm-close" aria-label="关闭玩法中心">✕</button>
    </header>
    <nav class="gm-tabs" role="tablist">
      <button type="button" role="tab" data-tab="daily">🎯 每日猜格</button>
      <button type="button" role="tab" data-tab="geo">📍 地图盲猜</button>
      <button type="button" role="tab" data-tab="duel">⚔️ 巅峰对决</button>
      <button type="button" role="tab" data-tab="settler">🏰 选址大师</button>
      <button type="button" role="tab" data-tab="atlas">🏅 图鉴</button>
    </nav>
    <div class="gm-pane"></div>`;
  document.getElementById('stage').appendChild(root);
  $('.gm-close', root).onclick = close;
  $('.gm-tabs', root).onclick = (e) => {
    const b = e.target.closest('button[data-tab]'); if (!b) return;
    switchTab(b.dataset.tab);
  };
}

function switchTab(next) {
  tab = next;
  // 切换标签时清理前一个玩法的地图临时态
  APP.banners?.setBlind?.(tab === 'geo' && geo && !geo.rounds[geo.round]?.locked);
  if (tab !== 'settler' && settlerG && MAP.highlight === settlerG.zoneHexes) { MAP.highlight = null; MAP.redraw(); }
  else if (tab === 'settler' && settlerG) { MAP.highlight = settlerG.zoneHexes; MAP.redraw(); }
  renderPane();
  MAP?.requestFrame();
}

function renderPane() {
  if (!root || !isOpen) return;
  root.querySelectorAll('.gm-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  const pane = $('.gm-pane', root);
  if (tab === 'atlas') {
    pane.innerHTML = APP.atlas ? APP.atlas.renderHtml() : '<div class="gm-loading">图鉴未载入</div>';
    pane.querySelectorAll('[data-at-prov]').forEach((b) => b.onclick = () => {
      close();
      APP.openProvince ? APP.openProvince(+b.dataset.atProv) : APP.focusPlace({ kind: 'province', ad: +b.dataset.atProv });
    });
    return;
  }
  if (!T) { pane.innerHTML = '<div class="gm-loading">正在载入真实地理题库…</div>'; return; }
  if (tab === 'daily') { if (!cur || cur.date !== todayCN()) loadToday(); renderDaily(pane); }
  else if (tab === 'geo') renderGeo(pane);
  else if (tab === 'duel') renderDuel(pane);
  else if (tab === 'settler') renderSettler(pane);
}

async function open(which) {
  if (which) tab = which;
  if (!root) buildDock();
  isOpen = true;
  root.classList.remove('hidden');
  document.body.classList.add('gm-open');
  APP.claimDrawer?.('game', close);
  APP.closePanel?.(); APP.closeProvince?.(); APP.closeCity?.({ restore: false }); APP.closeSandbox?.(); APP.closeCorridor?.();
  renderPane();
  if (!T) {
    try { T = await STORE.loadTable(); } catch (e) { $('.gm-pane', root).innerHTML = `<div class="gm-loading">题库载入失败：${esc(e.message)}</div>`; return; }
  }
  switchTab(tab);
}

function close() {
  if (!isOpen) return;
  isOpen = false;
  root?.classList.add('hidden');
  document.body.classList.remove('gm-open');
  APP.banners?.setBlind?.(false);
  if (settlerG && MAP.highlight === settlerG.zoneHexes) { MAP.highlight = null; MAP.redraw(); }
  APP.releaseDrawer?.('game');
  MAP?.requestFrame();
}

export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  if (!STORE.has('civ')) return;
  if (!document.querySelector('link[data-mod="daily"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/daily.css' + (app.assetVer || ''); l.dataset.mod = 'daily'; document.head.appendChild(l); }
  app.topButtons('玩法', '沉浸地图玩法：每日猜地块 · 地图盲猜 GeoGuessr · 巅峰对决 · 开局选址大师 · 神州图鉴', () => (isOpen ? close() : open()), '🎯');
  app.openGame = open;
  app.closeGame = close;
  if (typeof app.addEscLayer === 'function') app.addEscLayer(31, () => isOpen, close);

  MAP.staticOverlays.push({ mod: 'daily', draw: drawGameOverlay });

  // 地图盲猜 / 选址大师：在地图上直接点击插针
  app.onHexClick.unshift((i) => {
    if (!isOpen || i < 0) return false;
    if (tab === 'geo' && geo && !geo.done) {
      const r = geo.rounds[geo.round];
      if (!r || r.locked || STORE.grid.county[i] < 0) return true;
      r.pickHex = i;
      const g = STORE.grid;
      if (g.lon && g.lat) { r.pickLon = g.lon[i]; r.pickLat = g.lat[i]; }
      else { const [lo, la] = unproject(MAP.cx[i], MAP.cy[i]); r.pickLon = lo; r.pickLat = la; }
      renderPane(); MAP.requestFrame();
      return true;
    }
    if (tab === 'settler' && settlerG && !settlerG.locked) {
      if (!settlerG.zoneHexes.has(i)) return true;
      settlerG.pickHex = i;
      renderPane(); MAP.requestFrame();
      return true;
    }
    return false;
  });

  const initialHash = location.hash;
  const fromHash = (h) => { const m = /(?:^#|&)game(?:=(daily|geo|duel|settler|atlas))?(?:&|$)/.exec(h ?? location.hash); if (m) open(m[1] || 'daily'); };
  window.addEventListener('hashchange', () => fromHash());
  setTimeout(() => fromHash(initialHash), 1200);
}

export function puzzleFor(date) { const P = pool(); const ans = P[fnv1a('chinacivmap:' + date) % P.length]; return { no: puzzleNo(date), name: ans.name, adcode: ans.adcode, clues: T ? clues(ans) : null }; }
