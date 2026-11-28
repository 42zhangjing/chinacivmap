// 大战略活态舆图与氛围层（atmosphere.js）：
//   1. 静态制图底饰（cache: true）：真实 Albers 投影经纬网格丝线 + 东海古典罗盘玫瑰（随主题自动配色）
//   2. 动态微生命力层（默认开启，30fps 节能调度，页面隐藏 / 减少动效时自动暂停）：
//      - 沿真实 OSM 高铁干线流动的鎏金列车光粒与渐隐尾迹（后台载入 transport 图层后自动激活）
//      - 80 座奇观的错峰鎏金星芒微辉
//      - 夜色模式下的特大城市微光脉动 & 灾害视角下的强震/超强台风警戒波纹
//      - 柔和画幅暗角（Vignette）
//   3. 地图右上角悬浮「主题与动效切换条」（日光 / 夜色 / 古舆 + 动效开关），支持 T / M 快捷键
//   4. 公共流畅相机弧线飞行工具 app.flyTo(opts)
import { project } from './proj.js';

const TAU = Math.PI * 2;
const MOTION_KEY = 'chinaciv.motion.v1';
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

let APP = null, STORE = null, MAP = null;
let motionOn = true;
let rafId = 0, lastFrame = 0;
let hsrTracks = null; // [{xy: Float64Array, cum: Float64Array, total: number, bb: [x0,y0,x1,y1]}]
let hsrTrains = [];   // [{track, offset, speed, dir, phase}]
let wondersPt = [];   // [{x, y, col, phase, rank}]
let megaCities = [];  // [{x, y, pop, phase}]
let graticule = null; // {meridians, parallels, compass}
let barEl = null;

function initMotionPref() {
  try {
    const v = localStorage.getItem(MOTION_KEY);
    if (v === '0' || v === '1') return v === '1';
  } catch { /* */ }
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

// ---------- 真实 Albers 投影经纬线 ----------
function buildGraticule() {
  const meridians = [];
  for (let lon = 70; lon <= 140; lon += 10) {
    const pts = [];
    for (let lat = 14; lat <= 56; lat += 1.5) pts.push(project(lon, lat));
    meridians.push({ lon, pts });
  }
  const parallels = [];
  for (let lat = 20; lat <= 50; lat += 10) {
    const pts = [];
    for (let lon = 68; lon <= 142; lon += 2) pts.push(project(lon, lat));
    parallels.push({ lat, pts });
  }
  const compass = project(129.5, 25.2);
  return { meridians, parallels, compass };
}

function drawGraticule(ctx, map) {
  if (!graticule) graticule = buildGraticule();
  const th = APP?.tiles?.theme || 'day';
  const k = map.k, ox = map.ox, oy = map.oy, R = map.s * k;
  if (R > 26) return; // 放大到城市微观尺度时淡出经纬线，保持清爽
  const fade = 1 - clamp((R - 14) / 12, 0, 1);
  ctx.save();
  ctx.lineWidth = 0.75;
  ctx.strokeStyle = th === 'parchment'
    ? `rgba(88,64,36,${(0.16 * fade).toFixed(3)})`
    : th === 'night'
      ? `rgba(128,176,230,${(0.09 * fade).toFixed(3)})`
      : `rgba(218,200,152,${(0.10 * fade).toFixed(3)})`;
  ctx.setLineDash(th === 'parchment' ? [4, 4] : [3, 6]);
  ctx.beginPath();
  for (const m of graticule.meridians) {
    for (let j = 0; j < m.pts.length; j++) {
      const sx = (m.pts[j][0] - ox) * k, sy = (m.pts[j][1] - oy) * k;
      j ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy);
    }
  }
  for (const p of graticule.parallels) {
    for (let j = 0; j < p.pts.length; j++) {
      const sx = (p.pts[j][0] - ox) * k, sy = (p.pts[j][1] - oy) * k;
      j ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy);
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // 东海古典罗盘玫瑰（中远景可见）
  if (R < 10) {
    const [cx, cy] = map.w2s(graticule.compass[0], graticule.compass[1]);
    if (cx > -80 && cy > -80 && cx < map.W + 80 && cy < map.H + 80) {
      const rad = clamp(R * 12, 24, 52);
      const a = (th === 'parchment' ? 0.42 : th === 'night' ? 0.24 : 0.28) * (1 - clamp((R - 5) / 5, 0, 1));
      if (a > 0.02) drawCompassRose(ctx, cx, cy, rad, a, th);
    }
  }
  ctx.restore();
}

function drawCompassRose(ctx, x, y, r, alpha, th) {
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha;
  const stroke = th === 'parchment' ? '#5c3f20' : '#e6c882';
  const accent = th === 'parchment' ? '#9e3528' : '#f2d998';
  // 外环双圈
  ctx.strokeStyle = stroke; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, r * 0.86, 0, TAU); ctx.stroke();
  // 16 刻度
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i * TAU) / 16, r0 = i % 4 === 0 ? r * 0.72 : r * 0.86;
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.stroke();
  // 8 方位星芒
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI / 2 + (i * TAU) / 8;
    const len = i % 2 === 0 ? r * 0.92 : r * 0.56;
    const wid = i % 2 === 0 ? r * 0.14 : r * 0.09;
    const aL = a - Math.PI / 2, aR = a + Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len); ctx.lineTo(Math.cos(aR) * wid, Math.sin(aR) * wid); ctx.closePath();
    ctx.fillStyle = i === 0 ? accent : stroke; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len); ctx.lineTo(Math.cos(aL) * wid, Math.sin(aL) * wid); ctx.closePath();
    ctx.strokeStyle = stroke; ctx.lineWidth = 0.7; ctx.stroke();
  }
  ctx.font = `700 ${Math.round(r * 0.24)}px "Noto Serif SC", serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = accent; ctx.fillText('北', 0, -r * 1.18);
  ctx.restore();
}

// ---------- 高铁流光轨迹构建 ----------
function buildHsrTracks() {
  const tr = STORE.layers.transport;
  if (!tr?.lines) return;
  const raw = tr.lines.filter((l) => l.kind === 'hsr' && (l.coords?.length || 0) >= 2);
  const tracks = [];
  for (const l of raw) {
    const n = l.coords.length;
    const xy = new Float64Array(n * 2);
    const cum = new Float64Array(n);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let acc = 0;
    for (let j = 0; j < n; j++) {
      const [x, y] = project(l.coords[j][0], l.coords[j][1]);
      xy[2 * j] = x; xy[2 * j + 1] = y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (j > 0) acc += Math.hypot(x - xy[2 * (j - 1)], y - xy[2 * (j - 1) + 1]);
      cum[j] = acc;
    }
    if (acc >= 45000) tracks.push({ xy, cum, total: acc, bb: [x0, y0, x1, y1] });
  }
  tracks.sort((a, b) => b.total - a.total);
  hsrTracks = tracks.slice(0, 160);
  hsrTrains = [];
  // 每条骨干高铁按长度分配 1–3 列流光列车（确定性种子）
  let seed = 1337;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < hsrTracks.length; i++) {
    const t = hsrTracks[i];
    const count = t.total > 450000 ? 3 : t.total > 180000 ? 2 : 1;
    for (let c = 0; c < count; c++) {
      hsrTrains.push({
        track: t,
        offset: (c / count + rnd() * 0.25) % 1,
        speed: (72000 + rnd() * 38000) / t.total, // 世界米/秒归一化速度
        dir: (i + c) % 2 === 0 ? 1 : -1,
        phase: rnd() * TAU,
      });
    }
  }
}

function sampleTrack(track, frac) {
  const d = clamp(frac, 0, 1) * track.total;
  const cum = track.cum, xy = track.xy;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid; else hi = mid;
  }
  const seg = cum[hi] - cum[lo] || 1;
  const t = (d - cum[lo]) / seg;
  return [
    xy[2 * lo] + (xy[2 * hi] - xy[2 * lo]) * t,
    xy[2 * lo + 1] + (xy[2 * hi + 1] - xy[2 * lo + 1]) * t,
  ];
}

// ---------- 每帧动态微生命力 + 暗角 ----------
function drawAtmosphere(ctx, map) {
  const th = APP?.tiles?.theme || 'day';
  const W = map.W, H = map.H, k = map.k, ox = map.ox, oy = map.oy, R = map.s * k;
  const nowSec = performance.now() / 1000;
  const v = map.viewWorld(30);
  const inV = (x, y) => x >= v[0] && x <= v[2] && y >= v[1] && y <= v[3];
  const bbInV = (b) => !(b[2] < v[0] || b[0] > v[2] || b[3] < v[1] || b[1] > v[3]);

  // 1. 活态微动效（高铁流光、奇观星辉、城市夜光呼吸、灾害警戒环）
  if (motionOn) {
    const railLayerOn = APP.mapLayers ? APP.mapLayers.get('rail') : true;
    const wonderLayerOn = APP.mapLayers ? APP.mapLayers.get('wonders') : true;
    const isTerrainOrNight = APP.state.lens?.id === 'civ:terrain' || APP.state.lens?.id === 'eco:transport' || APP.state.lens?.id === 'eco:hsrtime' || th === 'night';

    // 1a. 高铁流光粒子
    if (hsrTracks && railLayerOn && isTerrainOrNight) {
      ctx.save();
      const headCol = th === 'night' ? '#fff4cc' : th === 'parchment' ? '#d95436' : '#fff7dc';
      const glowCol = th === 'night' ? 'rgba(255,204,92,0.85)' : th === 'parchment' ? 'rgba(196,72,44,0.65)' : 'rgba(245,204,108,0.75)';
      const tailRgb = th === 'night' ? '255,194,82' : th === 'parchment' ? '186,68,42' : '240,204,116';
      const headR = clamp(R * 0.14, 1.5, 3.2);
      const trailStep = clamp(34000 / Math.max(1, 1), 16000, 40000);
      for (const tr of hsrTrains) {
        if (!bbInV(tr.track.bb)) continue;
        let f = (tr.offset + nowSec * tr.speed * tr.dir) % 1;
        if (f < 0) f += 1;
        const [wx, wy] = sampleTrack(tr.track, f);
        if (!inV(wx, wy)) continue;
        const sx = (wx - ox) * k, sy = (wy - oy) * k;
        // 渐隐尾迹（4 段）
        const df = (trailStep / tr.track.total) * tr.dir;
        let px = sx, py = sy;
        for (let s = 1; s <= 4; s++) {
          const f2 = f - df * s * 0.45;
          if (f2 < 0 || f2 > 1) break;
          const [wx2, wy2] = sampleTrack(tr.track, f2);
          const x2 = (wx2 - ox) * k, y2 = (wy2 - oy) * k;
          if (Math.hypot(x2 - px, y2 - py) > 48) break;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x2, y2);
          ctx.strokeStyle = `rgba(${tailRgb},${((5 - s) / 5 * (th === 'night' ? 0.62 : 0.45)).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, headR * (1.15 - s * 0.18));
          ctx.lineCap = 'round'; ctx.stroke();
          px = x2; py = y2;
        }
        // 光晕 + 车头亮点
        ctx.beginPath(); ctx.arc(sx, sy, headR * 2.3, 0, TAU);
        ctx.fillStyle = glowCol; ctx.globalAlpha = th === 'night' ? 0.32 : 0.22; ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.arc(sx, sy, headR, 0, TAU);
        ctx.fillStyle = headCol; ctx.fill();
      }
      ctx.restore();
    }

    // 1b. 奇观鎏金微芒（只在视野内且不过分遮挡）
    if (wonderLayerOn && wondersPt.length && R >= 1.5 && !APP.state.cityView) {
      ctx.save();
      for (const w of wondersPt) {
        if (R < 3.5 && w.rank > 12) continue; // 远景只给代表性顶级奇观星辉，保持优雅克制
        if (!inV(w.x, w.y)) continue;
        const sx = (w.x - ox) * k, sy = (w.y - oy) * k;
        const pulse = 0.5 + 0.5 * Math.sin(nowSec * 1.85 + w.phase);
        const rad = clamp(R * 0.72, 4.5, 13) * (0.85 + 0.3 * pulse);
        // 呼吸外环
        ctx.beginPath(); ctx.arc(sx, sy, rad, 0, TAU);
        ctx.strokeStyle = w.col; ctx.lineWidth = 1.1;
        ctx.globalAlpha = (0.14 + 0.24 * pulse) * (th === 'parchment' ? 0.75 : 1);
        ctx.stroke();
        // 细腻四角星辉
        if (pulse > 0.55) {
          const sp = (pulse - 0.55) / 0.45;
          const sl = rad * (0.62 + 0.35 * sp);
          ctx.globalAlpha = sp * (th === 'night' ? 0.75 : 0.52);
          ctx.strokeStyle = th === 'parchment' ? '#8c5d1c' : '#fff3c4';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(sx - sl, sy); ctx.lineTo(sx + sl, sy);
          ctx.moveTo(sx, sy - sl); ctx.lineTo(sx, sy + sl);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 1c. 夜色模式下的特大城市呼吸灯晕
    if (th === 'night' && megaCities.length && !APP.state.cityView) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const c of megaCities) {
        if (!inV(c.x, c.y)) continue;
        const sx = (c.x - ox) * k, sy = (c.y - oy) * k;
        const p = 0.5 + 0.5 * Math.sin(nowSec * 1.1 + c.phase);
        const rad = clamp(R * 2.4, 14, 48) * (0.9 + 0.2 * p);
        const gr = ctx.createRadialGradient(sx, sy, 0, sx, sy, rad);
        gr.addColorStop(0, `rgba(255,220,130,${(0.11 + 0.08 * p).toFixed(3)})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(sx - rad, sy - rad, rad * 2, rad * 2);
      }
      ctx.restore();
    }

    // 1d. 灾害视角下的强震 / 超强台风警示呼吸环
    const ov = APP.state.lensRes?.ov || [];
    if ((ov.includes('quake') || ov.includes('typhoon')) && STORE.layers.hazards?.points) {
      ctx.save();
      const isQ = ov.includes('quake');
      const pts = STORE.layers.hazards.points.filter((p) => isQ ? (p.kind === 'earthquake' && (p.props?.mag || 0) >= 7.5) : (p.kind === 'typhoon_landfall' && (p.props?.windMs || 0) >= 48));
      for (let idx = 0; idx < pts.length; idx++) {
        const pt = pts[idx];
        const [wx, wy] = pt._xy || (pt._xy = project(pt.lon, pt.lat));
        if (!inV(wx, wy)) continue;
        const sx = (wx - ox) * k, sy = (wy - oy) * k;
        const t = (nowSec * 0.55 + idx * 0.27) % 1;
        const rad = (6 + t * 24) * clamp(R / 6, 0.7, 1.5);
        ctx.beginPath(); ctx.arc(sx, sy, rad, 0, TAU);
        ctx.strokeStyle = isQ ? `rgba(255,112,78,${((1 - t) * 0.65).toFixed(3)})` : `rgba(255,180,72,${((1 - t) * 0.6).toFixed(3)})`;
        ctx.lineWidth = 1.6; ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 2. 大战略柔和画幅暗角（Vignette）
  ctx.save();
  const rIn = Math.min(W, H) * 0.36, rOut = Math.hypot(W, H) * 0.62;
  const vg = ctx.createRadialGradient(W / 2, H / 2, rIn, W / 2, H / 2, rOut);
  if (th === 'parchment') {
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(0.75, 'rgba(72,52,24,0.06)');
    vg.addColorStop(1, 'rgba(48,32,14,0.28)');
  } else if (th === 'night') {
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(0.7, 'rgba(2,6,14,0.14)');
    vg.addColorStop(1, 'rgba(1,4,10,0.46)');
  } else {
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(0.74, 'rgba(5,12,22,0.08)');
    vg.addColorStop(1, 'rgba(4,10,18,0.34)');
  }
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

// ---------- 节能 30fps 调度 ----------
function shouldAnimate() {
  if (!motionOn || document.hidden || !MAP) return false;
  const modal = document.getElementById('modal');
  if (modal && !modal.classList.contains('hidden')) return false;
  return true;
}
function tick(ts) {
  rafId = 0;
  if (!shouldAnimate()) return;
  if (ts - lastFrame >= 33) { // ~30fps，丝滑且低功耗
    lastFrame = ts;
    MAP.requestFrame();
  }
  rafId = requestAnimationFrame(tick);
}
function syncLoop() {
  if (shouldAnimate()) {
    if (!rafId) rafId = requestAnimationFrame(tick);
  } else if (rafId) {
    cancelAnimationFrame(rafId); rafId = 0;
  }
}

// ---------- 悬浮主题 & 动效切换条 ----------
const THEMES = [
  { id: 'day', ic: '☀', label: '日光', title: '日光手绘舆图（快捷键 T 切换）' },
  { id: 'night', ic: '🌃', label: '夜色', title: '华灯夜色：基于真实建成区与 GDP 的卫星夜光灯海（T）' },
  { id: 'parchment', ic: '📜', label: '古舆', title: '青铜古舆：典藏青绿宣纸舆图（T）' },
];

function buildThemeBar() {
  const stage = document.getElementById('stage'); if (!stage) return;
  barEl = document.createElement('div');
  barEl.id = 'theme-bar'; barEl.className = 'panel';
  barEl.setAttribute('role', 'toolbar'); barEl.setAttribute('aria-label', '地图主题与动效');
  barEl.innerHTML = THEMES.map((t) => `<button type="button" class="th-btn" data-theme="${t.id}" title="${t.title}"><span class="th-ic">${t.ic}</span><span class="th-l">${t.label}</span></button>`).join('')
    + `<span class="th-sep" aria-hidden="true"></span><button type="button" class="th-btn th-motion" data-act="motion" title="开关高铁流光、奇观星辉等动态效果（快捷键 M）"><span class="th-ic">✨</span><span class="th-l">动效</span></button>`;
  stage.appendChild(barEl);
  barEl.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.theme) { APP.tiles?.setTheme?.(b.dataset.theme); syncBar(); }
    else if (b.dataset.act === 'motion') { setMotion(!motionOn); }
  });
  syncBar();
}

function syncBar() {
  if (!barEl) return;
  const cur = APP.tiles?.theme || 'day';
  barEl.querySelectorAll('[data-theme]').forEach((b) => {
    const on = b.dataset.theme === cur;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  });
  const mb = barEl.querySelector('[data-act="motion"]');
  if (mb) { mb.classList.toggle('on', motionOn); mb.setAttribute('aria-pressed', motionOn); }
}

function setMotion(on) {
  motionOn = !!on;
  try { localStorage.setItem(MOTION_KEY, motionOn ? '1' : '0'); } catch { /* */ }
  syncBar();
  syncLoop();
  MAP?.requestFrame();
}

// ---------- 公共流畅飞行动画 ----------
let flyRaf = 0;
function flyTo({ lon, lat, hexes, zoomPx, ms = 720, padRight = 0, padBottom = 0 } = {}) {
  const m = MAP; if (!m) return;
  cancelAnimationFrame(flyRaf);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (hexes?.length) {
    for (const i of hexes) { x0 = Math.min(x0, m.cx[i] - m.s); x1 = Math.max(x1, m.cx[i] + m.s); y0 = Math.min(y0, m.cy[i] - m.s); y1 = Math.max(y1, m.cy[i] + m.s); }
  } else if (lon != null && lat != null) {
    const [wx, wy] = project(lon, lat);
    const sp = m.s * 3; x0 = wx - sp; x1 = wx + sp; y0 = wy - sp; y1 = wy + sp;
  } else return;
  const vw = Math.max(160, m.W - padRight - 60), vh = Math.max(140, m.H - padBottom - 60);
  let k1 = zoomPx ? zoomPx / (m.s * Math.sqrt(3)) : Math.min(vw / (x1 - x0), vh / (y1 - y0));
  k1 = clamp(k1, 1e-6, 0.0055);
  const cx1 = (x0 + x1) / 2, cy1 = (y0 + y1) / 2;
  const cxScreen = (m.W - padRight) / 2, cyScreen = (m.H - padBottom) / 2;
  const k0 = m.k, cx0 = m.ox + cxScreen / k0, cy0 = m.oy + cyScreen / k0;
  const dist = Math.hypot(cx1 - cx0, cy1 - cy0) * Math.min(k0, k1);
  const arc = dist > m.W * 0.9 ? Math.min(0.95, Math.log(dist / m.W + 1) * 0.55) : 0;
  const t0 = performance.now();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  m._touched = true;
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / ms), e = ease(t);
    const k = Math.exp(Math.log(k0) + (Math.log(k1) - Math.log(k0)) * e - arc * Math.sin(Math.PI * e));
    const cx = cx0 + (cx1 - cx0) * e, cy = cy0 + (cy1 - cy0) * e;
    m.k = k; m.ox = cx - cxScreen / k; m.oy = cy - cyScreen / k;
    if (t < 1) { m.requestFrame(); flyRaf = requestAnimationFrame(step); }
    else { flyRaf = 0; m.redraw(); }
  };
  flyRaf = requestAnimationFrame(step);
}

// ---------- 安装 ----------
export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  if (!document.querySelector('link[data-mod="atmosphere"]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/atmosphere.css' + (app.assetVer || ''); l.dataset.mod = 'atmosphere'; document.head.appendChild(l);
  }
  motionOn = initMotionPref();
  const civ = await STORE.layer('civ');
  if (civ?.wonders) {
    const WCOL = { heritage: '#f4cf74', natural: '#8fd07a', park: '#8fd07a', university: '#7fb8f2', science: '#7fb8f2', religious: '#d6c3f0', engineering: '#cfdce8' };
    wondersPt = civ.wonders.filter((w) => w.lon != null && w.lat != null).map((w, idx) => {
      const [x, y] = project(w.lon, w.lat);
      return { x, y, col: WCOL[w.kind] || '#f4cf74', phase: (idx * 1.618) % TAU, rank: w.rank || 99 };
    });
  }
  if (civ?.cities) {
    megaCities = civ.cities.filter((c) => (c.pop?.value || 0) >= 8e6 && c.lon != null).map((c, idx) => {
      const [x, y] = project(c.lon, c.lat);
      return { x, y, pop: c.pop.value, phase: (idx * 2.13) % TAU };
    });
  }

  // 注册叠加层：经纬网进缓存，活态微动效与暗角在每帧最上层前（banners 之前或之后均可，放在这里可柔和覆盖底图）
  MAP.staticOverlays.push(
    { cache: true, mod: 'atmosphere', draw: drawGraticule },
    { mod: 'atmosphere', draw: drawAtmosphere },
  );

  buildThemeBar();
  if (Array.isArray(app.tiles?.onThemeChange)) app.tiles.onThemeChange.push(() => syncBar());

  // 后台静默载入高铁线，让开场即有高铁流光脉动（不阻塞首屏）
  const loadHsr = () => {
    if (hsrTracks) return;
    if (STORE.layers.transport) { buildHsrTracks(); syncLoop(); return; }
    if (!STORE.has('transport')) return;
    STORE.layer('transport').then(() => { buildHsrTracks(); syncLoop(); MAP.redraw(); }).catch(() => {});
  };
  setTimeout(loadHsr, 550);

  // 页面显隐 / 弹窗开关监听：节能暂停
  document.addEventListener('visibilitychange', syncLoop);
  const modal = document.getElementById('modal');
  if (modal) new MutationObserver(syncLoop).observe(modal, { attributes: true, attributeFilter: ['class'] });

  // 快捷键 T 切换主题，M 开关动效
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const md = document.getElementById('modal'); if (md && !md.classList.contains('hidden')) return;
    if (e.key === 't' || e.key === 'T') {
      const order = ['day', 'night', 'parchment'];
      const idx = order.indexOf(APP.tiles?.theme || 'day');
      const next = order[(idx + 1) % order.length];
      APP.tiles?.setTheme?.(next);
      syncBar();
    } else if (e.key === 'm' || e.key === 'M') {
      setMotion(!motionOn);
    }
  });

  app.flyTo = flyTo;
  app.atmosphere = { get motion() { return motionOn; }, setMotion, syncLoop };
  syncLoop();
}
