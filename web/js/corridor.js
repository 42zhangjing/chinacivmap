// 千里纵览：真实海拔地形剖面 + 沿线人文曲线 + 城市经济引力走廊（corridor.js）
//   · 预设 5 条中国经典地理走廊（三级阶梯 / 胡焕庸线 / 京广纵贯 / 丝路河西 / 长江黄金水道）
//   · 支持在地图上任意点选 A → B 两点，实时采样 96 个等距点，读取真实 terrain / civ / economy / population / hsraccess 数据
//   · 绘制互动 Canvas 海拔山脉剖面图 + 可叠加曲线（人口密度 / GDP 密度 / 年均温 / 年降水 / 食物产出）
//   · 鼠标划过剖面图时，地图上同步出现跟随移动的鎏金准星并播报沿途省县/海拔/河流
import { project, unproject } from './proj.js';
import { fmt } from './scales.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const R_EARTH = 6371;

const PRESETS = [
  { id: 'stairs', name: '三级阶梯', sub: '拉萨 → 上海', a: [91.11, 29.65, '拉萨'], b: [121.47, 31.23, '上海'] },
  { id: 'hu', name: '胡焕庸线', sub: '黑河 → 腾冲', a: [127.53, 50.25, '黑河'], b: [98.49, 25.02, '腾冲'] },
  { id: 'jingguang', name: '京广动脉', sub: '北京 → 广州', a: [116.41, 39.90, '北京'], b: [113.26, 23.13, '广州'] },
  { id: 'silk', name: '丝路河西', sub: '西安 → 乌鲁木齐', a: [108.94, 34.34, '西安'], b: [87.62, 43.82, '乌鲁木齐'] },
  { id: 'yangtze', name: '长江走廊', sub: '成都 → 上海', a: [104.07, 30.67, '成都'], b: [121.47, 31.23, '上海'] },
];

const METRICS = [
  { id: 'gold', label: 'GDP 密度', unit: '点', col: '#f2c94c', get: (S, i) => S.layers.civ?.hex?.gold?.[i] ?? null },
  { id: 'pop', label: '人口', unit: '人/格', col: '#e87a90', layer: 'population', get: (S, i) => S.layers.population?.hex?.pop?.[i] ?? null },
  { id: 'tAnn', label: '年均气温', unit: '°C', col: '#ff9654', get: (S, i) => S.layers.terrain?.hex?.tAnn?.[i] ?? null },
  { id: 'precip', label: '年降水量', unit: 'mm', col: '#60b8f0', get: (S, i) => S.layers.terrain?.hex?.precip?.[i] ?? null },
  { id: 'food', label: '食物产出', unit: '点', col: '#84d464', get: (S, i) => S.layers.civ?.hex?.food?.[i] ?? null },
];

let APP = null, STORE = null, MAP = null;
let root = null, cv = null, ctx2d = null;
let open = false;
let ptA = null, ptB = null; // {wx, wy, lon, lat, label, hex}
let pickStep = 0; // 0 = 完成或闲置，1 = 等待点 B（选完 A 后）
let samples = []; // [{t, km, wx, wy, hex, elev, val, county, prov, river, terrain}]
let metricId = 'gold';
let hoverIdx = -1;
let activePreset = null;

function distKm(a, b) {
  const r = Math.PI / 180;
  const dLa = (b.lat - a.lat) * r, dLo = (b.lon - a.lon) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

function hexAtWorld(wx, wy) {
  const s = MAP.s, SQ3 = Math.sqrt(3);
  const qf = (SQ3 / 3 * wx - wy / 3) / s, rf = (2 / 3 * wy) / s;
  let xc = qf, zc = rf, yc = -xc - zc;
  let rx = Math.round(xc), ry = Math.round(yc), rz = Math.round(zc);
  const dx = Math.abs(rx - xc), dy = Math.abs(ry - yc), dz = Math.abs(rz - zc);
  if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry;
  const idx = MAP.key.get(rx + ',' + rz);
  return idx === undefined ? -1 : idx;
}

function makePointFromLonLat(lon, lat, label) {
  const [wx, wy] = project(lon, lat);
  const hex = hexAtWorld(wx, wy);
  const c = hex >= 0 ? STORE.countyOfHex(hex) : null;
  return { wx, wy, lon, lat, hex, label: label || (c ? (STORE.cityName(c.city) || c.name) : `${lon.toFixed(1)}°E, ${lat.toFixed(1)}°N`) };
}

function makePointFromHex(i) {
  const wx = MAP.cx[i], wy = MAP.cy[i];
  const [lon, lat] = unproject(wx, wy);
  const c = STORE.countyOfHex(i);
  const label = c ? (c.name === STORE.cityName(c.city) ? c.name : `${STORE.cityName(c.city) || STORE.provName(c.prov)}·${c.name}`) : `格 #${i}`;
  return { wx, wy, lon, lat, hex: i, label };
}

async function computeProfile() {
  samples = [];
  if (!ptA || !ptB) { renderStats(); drawChart(); MAP?.requestFrame(); return; }
  const m = METRICS.find((x) => x.id === metricId) || METRICS[0];
  if (m.layer && !STORE.layers[m.layer] && STORE.has(m.layer)) {
    try { await STORE.layer(m.layer); } catch { /* ignore */ }
  }
  const T = STORE.layers.terrain?.hex || {};
  const C = STORE.layers.civ?.hex || {};
  const totalKm = distKm(ptA, ptB);
  const STEPS = 110;
  for (let s = 0; s <= STEPS; s++) {
    const t = s / STEPS;
    const wx = ptA.wx + (ptB.wx - ptA.wx) * t;
    const wy = ptA.wy + (ptB.wy - ptA.wy) * t;
    const hex = hexAtWorld(wx, wy);
    const isChina = hex >= 0 && STORE.grid.county[hex] >= 0;
    const c = isChina ? STORE.countyOfHex(hex) : null;
    const elev = hex >= 0 && T.elevMean?.[hex] != null ? T.elevMean[hex] : null;
    const val = isChina ? m.get(STORE, hex) : null;
    samples.push({
      t, km: totalKm * t, wx, wy, hex,
      elev: elev != null ? Math.max(0, elev) : null,
      val,
      county: c?.name || '',
      city: c ? STORE.cityName(c.city) : '',
      prov: c ? STORE.provName(c.prov) : '',
      river: hex >= 0 ? (T.riverName?.[hex] || '') : '',
      terrain: hex >= 0 ? (C.terrain?.[hex] || '') : '',
      isWater: hex >= 0 && APP.tiles?.isWater?.(hex),
    });
  }
  renderStats();
  drawChart();
  MAP?.requestFrame();
}

function findCityOfPoint(pt) {
  if (!pt || pt.hex < 0) return null;
  const c = STORE.countyOfHex(pt.hex);
  if (!c) return null;
  return (STORE.layers.civ?.cities || []).find((x) => x.adcode === c.city) || null;
}

function renderStats() {
  if (!root) return;
  const info = $('.cr-stats', root);
  if (!ptA || !ptB || !samples.length) {
    info.innerHTML = `<span class="cr-tip-idle">${pickStep === 1 ? `已选起点 <b>${esc(ptA.label)}</b>，请在地图上点击终点 B…` : '点击上方经典走廊，或在地图上直接依次点击起点 A 与终点 B'}</span>`;
    return;
  }
  const totalKm = Math.round(distKm(ptA, ptB));
  const elevs = samples.map((s) => s.elev).filter((v) => v != null);
  const maxE = elevs.length ? Math.max(...elevs) : 0;
  const minE = elevs.length ? Math.min(...elevs) : 0;
  const maxPt = samples.find((s) => s.elev === maxE);
  let climb = 0;
  for (let k = 1; k < samples.length; k++) {
    if (samples[k].elev != null && samples[k - 1].elev != null && samples[k].elev > samples[k - 1].elev) climb += samples[k].elev - samples[k - 1].elev;
  }
  const provs = [...new Set(samples.map((s) => s.prov).filter(Boolean))];
  const rivers = [...new Set(samples.map((s) => s.river).filter(Boolean))].slice(0, 4);

  // 两端城市经济引力示意（仅两端落在有 GDP 的城市时展示，严格注明为引力模型）
  const cA = findCityOfPoint(ptA), cB = findCityOfPoint(ptB);
  let gravHtml = '';
  if (cA && cB && cA.adcode !== cB.adcode && cA.gdp?.value && cB.gdp?.value) {
    const gIdx = Math.sqrt(cA.gdp.value * cB.gdp.value) / Math.max(80, totalKm);
    const estHsrH = totalKm / 235;
    gravHtml = `<span title="经济引力模型 √(GDP_A × GDP_B) / 距离（模型示意，非实测 OD 客流）">⚡ 引力指数 <b>${gIdx.toFixed(1)}</b></span>
      <span title="按高铁均速 ~235 km/h 粗略估算直线等效耗时">🚄 参考约 <b>${estHsrH.toFixed(1)} h</b></span>`;
  }

  info.innerHTML = `
    <span>📍 <b>${esc(ptA.label)}</b> → <b>${esc(ptB.label)}</b></span>
    <span>📏 直线 <b>${totalKm.toLocaleString('zh-CN')} km</b></span>
    <span>⛰ 最高 <b>${Math.round(maxE).toLocaleString('zh-CN')} m</b>${maxPt?.county ? ` (${esc(maxPt.county)})` : ''} · 最低 ${Math.round(minE)} m · 爬升 ${Math.round(climb).toLocaleString('zh-CN')} m</span>
    <span>🗺 途经 <b>${provs.length}</b> 省${rivers.length ? ` · 跨越 ${esc(rivers.join('、'))}` : ''}</span>
    ${gravHtml}`;
}

function drawChart() {
  if (!cv || !ctx2d || !open) return;
  const W = cv.clientWidth || 640, H = cv.clientHeight || 136;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const g = ctx2d;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);

  if (!samples.length) {
    g.fillStyle = 'rgba(185,171,136,0.55)';
    g.font = '12.5px system-ui, "PingFang SC", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('在地图上点选 A、B 两点或选择上方走廊，实时剖开中国真实地形与经济剖面', W / 2, H / 2);
    return;
  }

  const L = 44, R = 48, T = 14, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const elevs = samples.map((s) => s.elev).filter((v) => v != null);
  const maxE = Math.max(500, Math.ceil((Math.max(0, ...elevs) * 1.12) / 500) * 500);
  const X = (k) => L + (k / (samples.length - 1)) * pw;
  const YE = (e) => T + ph - (clamp(e || 0, 0, maxE) / maxE) * ph;

  // 水平海拔参考线
  g.font = '10px system-ui, sans-serif';
  g.lineWidth = 1;
  for (let step = 0; step <= 3; step++) {
    const ev = (maxE * step) / 3;
    const y = Math.round(YE(ev)) + 0.5;
    g.strokeStyle = 'rgba(201,164,92,0.14)';
    g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
    g.fillStyle = 'rgba(185,171,136,0.75)'; g.textAlign = 'right'; g.textBaseline = 'middle';
    g.fillText(ev >= 1000 ? (ev / 1000).toFixed(1) + 'km' : Math.round(ev) + 'm', L - 5, y);
  }

  // 海拔剖面渐变山体剪影
  const grad = g.createLinearGradient(0, T, 0, T + ph);
  grad.addColorStop(0, 'rgba(236, 240, 244, 0.88)');
  grad.addColorStop(0.28, 'rgba(176, 152, 114, 0.72)');
  grad.addColorStop(0.65, 'rgba(128, 154, 88, 0.58)');
  grad.addColorStop(1, 'rgba(42, 74, 96, 0.42)');
  g.beginPath();
  g.moveTo(X(0), T + ph);
  for (let k = 0; k < samples.length; k++) g.lineTo(X(k), YE(samples[k].elev ?? 0));
  g.lineTo(X(samples.length - 1), T + ph);
  g.closePath();
  g.fillStyle = grad; g.fill();

  // 山脊轮廓线
  g.beginPath();
  for (let k = 0; k < samples.length; k++) {
    const x = X(k), y = YE(samples[k].elev ?? 0);
    k ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.strokeStyle = 'rgba(236, 208, 142, 0.85)'; g.lineWidth = 1.6; g.stroke();

  // 叠加指标曲线（右轴）
  const m = METRICS.find((x) => x.id === metricId) || METRICS[0];
  const vals = samples.map((s) => s.val).filter((v) => v != null && isFinite(v));
  if (vals.length) {
    const useLog = m.id === 'gold' || m.id === 'pop' || m.id === 'food';
    const tf = (v) => (useLog ? Math.log10(1 + Math.max(0, v)) : v);
    const tvs = vals.map(tf);
    let vlo = Math.min(...tvs), vhi = Math.max(...tvs);
    if (vhi <= vlo) vhi = vlo + 1;
    const YV = (v) => T + ph - ((tf(v) - vlo) / (vhi - vlo)) * ph * 0.9;
    g.beginPath();
    let started = false;
    for (let k = 0; k < samples.length; k++) {
      const v = samples[k].val;
      if (v == null || !isFinite(v)) { started = false; continue; }
      const x = X(k), y = YV(v);
      if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
    }
    g.strokeStyle = m.col; g.lineWidth = 2; g.stroke();
    // 右轴标签
    g.fillStyle = m.col; g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillText(fmt(Math.max(...vals)), L + pw + 5, T);
    g.textBaseline = 'bottom';
    g.fillText(fmt(Math.min(...vals)), L + pw + 5, T + ph);
  }

  // 底轴距离标注
  const totalKm = samples[samples.length - 1].km;
  g.fillStyle = 'rgba(185,171,136,0.85)'; g.textBaseline = 'top';
  g.textAlign = 'left'; g.fillText('0 km · ' + ptA.label.slice(0, 8), L, T + ph + 5);
  g.textAlign = 'center'; g.fillText(Math.round(totalKm / 2).toLocaleString('zh-CN') + ' km', L + pw / 2, T + ph + 5);
  g.textAlign = 'right'; g.fillText(ptB.label.slice(0, 8) + ' · ' + Math.round(totalKm).toLocaleString('zh-CN') + ' km', L + pw, T + ph + 5);

  // 悬停探测线与读数浮窗
  if (hoverIdx >= 0 && hoverIdx < samples.length) {
    const s = samples[hoverIdx];
    const hx = X(hoverIdx), hy = YE(s.elev ?? 0);
    g.strokeStyle = 'rgba(255,244,200,0.8)'; g.lineWidth = 1; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(hx, T); g.lineTo(hx, T + ph); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.arc(hx, hy, 4, 0, Math.PI * 2); g.fillStyle = '#fff5d0'; g.fill(); g.strokeStyle = '#182230'; g.lineWidth = 1.5; g.stroke();
    const txt = `${Math.round(s.km)}km · ${s.prov ? s.prov.replace(/(省|市|自治区|壮族|回族|维吾尔)/g, '') + ' ' : ''}${s.county || (s.isWater ? '水域' : '境外')} · 海拔 ${s.elev != null ? Math.round(s.elev) + 'm' : '—'}${s.river ? ' · ' + s.river : ''}${s.val != null ? ` · ${m.label} ${fmt(s.val)}` : ''}`;
    g.font = '600 11px system-ui, "PingFang SC", sans-serif';
    const tw = g.measureText(txt).width + 14;
    const bx = clamp(hx - tw / 2, L, L + pw - tw);
    g.fillStyle = 'rgba(12,20,30,0.94)'; g.strokeStyle = 'rgba(236,208,142,0.85)'; g.lineWidth = 1;
    g.beginPath(); g.roundRect ? g.roundRect(bx, 2, tw, 18, 4) : g.rect(bx, 2, tw, 18); g.fill(); g.stroke();
    g.fillStyle = '#f5e4b4'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(txt, bx + 7, 11.5);
  }
}

// ---------- 地图叠加：发光走廊弧线 + A/B 端点 + 悬停同步准星 ----------
function drawOverlay(ctx, map) {
  if (!open || !ptA) return;
  const [ax, ay] = map.w2s(ptA.wx, ptA.wy);
  ctx.save();
  if (ptB) {
    const [bx, by] = map.w2s(ptB.wx, ptB.wy);
    // 发光走廊线
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(242, 201, 76, 0.25)'; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.strokeStyle = 'rgba(12, 18, 28, 0.85)'; ctx.lineWidth = 4.2;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.strokeStyle = '#ffe599'; ctx.lineWidth = 2; ctx.setLineDash([8, 5]);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.setLineDash([]);
    drawPin(ctx, bx, by, 'B', ptB.label);
  }
  drawPin(ctx, ax, ay, 'A', ptA.label);

  // 剖面图悬停联动准星
  if (hoverIdx >= 0 && hoverIdx < samples.length) {
    const s = samples[hoverIdx];
    const [sx, sy] = map.w2s(s.wx, s.wy);
    ctx.beginPath(); ctx.arc(sx, sy, 10, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 232, 150, 0.9)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(sx, sy, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#fff9df'; ctx.fill();
  }
  ctx.restore();
}

function drawPin(ctx, x, y, code, label) {
  ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2);
  ctx.fillStyle = code === 'A' ? '#c84b3a' : '#2d7ab8'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#ffe69c'; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = '700 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(code, x, y + 0.5);
  if (label) {
    ctx.font = '600 11.5px "Noto Serif SC", serif';
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(12,20,30,0.9)'; ctx.strokeStyle = 'rgba(201,164,92,0.85)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - w / 2, y - 32, w, 18, 4) : ctx.rect(x - w / 2, y - 32, w, 18); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#f5e4b4'; ctx.fillText(label, x, y - 22.5);
  }
}

// ---------- UI 构建与控制 ----------
function buildUI() {
  root = document.createElement('section');
  root.id = 'corridor'; root.className = 'panel hidden';
  root.setAttribute('aria-label', '千里纵览：地理剖面与走廊分析');
  root.innerHTML = `
    <div class="cr-head">
      <span class="cr-title">📏 千里纵览 <small>真实海拔剖面 · 在地图点选两点</small></span>
      <div class="cr-presets">${PRESETS.map((p) => `<button type="button" data-pre="${p.id}" title="${p.sub}">${p.name}</button>`).join('')}</div>
      <div class="cr-metrics">${METRICS.map((m) => `<button type="button" data-met="${m.id}" class="${m.id === metricId ? 'on' : ''}" style="--mc:${m.col}">${m.label}</button>`).join('')}</div>
      <button type="button" class="cr-act" data-act="repick" title="重新在地图上点选 A、B 两点">🎯 重选两点</button>
      <button type="button" class="icon-btn cr-close" aria-label="关闭千里纵览">✕</button>
    </div>
    <div class="cr-stats"></div>
    <div class="cr-chart"><canvas></canvas></div>`;
  document.getElementById('stage').appendChild(root);
  cv = $('.cr-chart canvas', root);
  ctx2d = cv.getContext('2d');

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('cr-close')) { closeCorridor(); return; }
    if (b.dataset.pre) { selectPreset(b.dataset.pre); return; }
    if (b.dataset.met) {
      metricId = b.dataset.met;
      root.querySelectorAll('[data-met]').forEach((x) => x.classList.toggle('on', x.dataset.met === metricId));
      computeProfile();
      return;
    }
    if (b.dataset.act === 'repick') {
      ptA = null; ptB = null; pickStep = 0; samples = []; hoverIdx = -1; activePreset = null;
      root.querySelectorAll('[data-pre]').forEach((x) => x.classList.remove('on'));
      renderStats(); drawChart(); MAP.requestFrame();
    }
  });

  cv.addEventListener('pointermove', (e) => {
    if (!samples.length) return;
    const W = cv.clientWidth || 640, L = 44, R = 48, pw = W - L - R;
    const f = clamp((e.offsetX - L) / pw, 0, 1);
    hoverIdx = Math.round(f * (samples.length - 1));
    drawChart(); MAP.requestFrame();
  });
  cv.addEventListener('pointerleave', () => { hoverIdx = -1; drawChart(); MAP.requestFrame(); });
  window.addEventListener('resize', () => { if (open) drawChart(); });
}

function selectPreset(id) {
  const p = PRESETS.find((x) => x.id === id); if (!p) return;
  activePreset = id;
  ptA = makePointFromLonLat(p.a[0], p.a[1], p.a[2]);
  ptB = makePointFromLonLat(p.b[0], p.b[1], p.b[2]);
  pickStep = 0; hoverIdx = -1;
  root.querySelectorAll('[data-pre]').forEach((x) => x.classList.toggle('on', x.dataset.pre === id));
  computeProfile();
  // 框住整条走廊
  const hs = [ptA.hex, ptB.hex].filter((h) => h >= 0);
  if (hs.length) APP.flyTo?.({ hexes: hs, padBottom: 230, ms: 700 });
}

function openCorridor() {
  if (!root) buildUI();
  open = true;
  root.classList.remove('hidden');
  document.body.classList.add('cr-open');
  APP.closePanel?.();
  APP.closeProvince?.();
  APP.closeCity?.({ restore: false });
  APP.closeSandbox?.();
  APP.closeGame?.();
  if (!ptA && !ptB) selectPreset('stairs');
  else { renderStats(); drawChart(); MAP.requestFrame(); }
}

function closeCorridor() {
  if (!open) return;
  open = false; hoverIdx = -1;
  root?.classList.add('hidden');
  document.body.classList.remove('cr-open');
  MAP?.requestFrame();
}

export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  if (!STORE.has('terrain') || !STORE.has('civ')) return;
  if (!document.querySelector('link[data-mod="corridor"]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/corridor.css' + (app.assetVer || ''); l.dataset.mod = 'corridor'; document.head.appendChild(l);
  }
  app.topButtons('纵览', '千里纵览：点选地图任意两点，绘制真实海拔地形剖面与沿线经济/气候曲线', () => (open ? closeCorridor() : openCorridor()), '📏');
  app.openCorridor = openCorridor;
  app.closeCorridor = closeCorridor;
  if (typeof app.addEscLayer === 'function') app.addEscLayer(32, () => open, closeCorridor);

  MAP.staticOverlays.push({ mod: 'corridor', draw: drawOverlay });

  // 打开纵览时拦截地图点击，用于顺手点选 A → B 两点
  app.onHexClick.unshift((i) => {
    if (!open || i < 0) return false;
    activePreset = null;
    root?.querySelectorAll('[data-pre]').forEach((x) => x.classList.remove('on'));
    if (pickStep === 0) {
      ptA = makePointFromHex(i); ptB = null; pickStep = 1; samples = []; hoverIdx = -1;
      renderStats(); drawChart(); MAP.requestFrame();
    } else {
      ptB = makePointFromHex(i); pickStep = 0; hoverIdx = -1;
      computeProfile();
    }
    return true;
  });
}
