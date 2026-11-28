// 六边形地图渲染器（Canvas 2D）。世界坐标 = Albers 投影米（y 向下）。
//
// 性能：六边形填充、边界、under / cache 叠加层先画到一张离屏画布（视口 + 边距）。
// 平移时只把离屏画布贴上去；缩放时先把它按比例缩放预览，停顿 ~120 ms 后再重画。
// 任何外部调用 redraw() 都视为"内容变了"（fill / overlays / highlight），会重建离屏画布；
// 内部的平移、缩放、悬停只调用 requestFrame()，不重建。
//
// 叠加层 {draw(ctx, map), under?, cache?}：
//   under: true  → 画进离屏画布，位于边界之下
//   cache: true  → 画进离屏画布，位于边界之上（标签、点要素等静态内容）
//   其它         → 每帧直接画在屏幕上（悬停、动画等）
// map.overlays 由当前视角给出（切换视角时被替换）；map.staticOverlays 常驻（城市、奇观等）。
//
// 地块渲染器 map.tileRenderer（tiles.js 设置，可为空）：
//   drawBase(ctx, map) → true 表示已画好底图（手绘地块 + 视角着色），此时跳过按 fill 的平面填充；
//   drawBorders(ctx, map) 在 borderSets 之前画省界 / 国界；ownsGrid: true 时本文件不再画网格线。
// map.Rpx() = 六边形外接半径（CSS 像素），细节分级都按它判断。
// 叠加层绘制时可用 map.viewWorld() 取当前（离屏）视口的世界坐标范围做裁剪。
import { project } from './proj.js';

const SQ3 = Math.sqrt(3);
// 尖顶六边形角点（相对中心，单位：外接半径）
const CORNERS = [0, 1, 2, 3, 4, 5].map((k) => { const a = (Math.PI / 180) * (60 * k - 30); return [Math.cos(a), Math.sin(a)]; });
const CX = CORNERS.map((c) => c[0]), CY = CORNERS.map((c) => c[1]);
// 轴向邻居方向 → 共享边的两个角点下标
const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const DIR_EDGE = [[0, 1], [5, 0], [4, 5], [3, 4], [2, 3], [1, 2]];
const now = () => performance.now();

export class HexMap {
  constructor(canvas, grid) {
    this.cv = canvas; this.ctx = canvas.getContext('2d');
    this.g = grid; this.N = grid.count; this.s = grid.hexSizeM;
    this.cx = new Float64Array(this.N); this.cy = new Float64Array(this.N);
    this.key = new Map();
    for (let i = 0; i < this.N; i++) {
      const q = grid.q[i], r = grid.r[i];
      this.cx[i] = this.s * SQ3 * (q + r / 2); this.cy[i] = this.s * 1.5 * r;
      this.key.set(q + ',' + r, i);
    }
    this.nb = new Int32Array(this.N * 6).fill(-1);
    for (let i = 0; i < this.N; i++) DIRS.forEach(([dq, dr], d) => { const j = this.key.get((grid.q[i] + dq) + ',' + (grid.r[i] + dr)); if (j !== undefined) this.nb[i * 6 + d] = j; });
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
    for (let i = 0; i < this.N; i++) {
      const x = this.cx[i], y = this.cy[i];
      if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y;
      if (grid.land[i] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    this.bounds = [x0, y0, x1, y1];
    const p = this.s * 2;
    this.allBounds = [a0 - p, b0 - p, a1 + p, b1 + p]; // 含外围格
    this.fill = new Array(this.N).fill(null);
    this.overlays = []; // 当前视角的叠加层
    this.staticOverlays = []; // 常驻叠加层
    this.borderSets = []; // {test(i,j)→bool, color, width, minPx?, dash?}
    this.tileRenderer = null; // 见文件头
    this.hover = -1; this.selected = -1; this._highlight = null; // Set of hex
    this.dpr = 1; this.k = 1; this.ox = 0; this.oy = 0; this.W = 0; this.H = 0;
    this._raf = 0; this._dirty = true; this._cache = null; this._zoomTimer = 0; this._lastBuild = 0;
    this.stats = { builds: 0, lastBuildMs: 0, frames: 0, lastFrameMs: 0 };
    this._bindEvents();
    this.resize();
    this.home();
  }
  get highlight() { return this._highlight; }
  set highlight(v) { this._highlight = v; this._dirty = true; }
  // ---- 坐标 ----
  w2s(x, y) { return [(x - this.ox) * this.k, (y - this.oy) * this.k]; }
  s2w(px, py) { return [px / this.k + this.ox, py / this.k + this.oy]; }
  lonlat2s(lon, lat) { const [x, y] = project(lon, lat); return this.w2s(x, y); }
  // 当前绘制目标（屏幕或离屏画布）对应的世界坐标范围 [x0,y0,x1,y1]
  viewWorld(padPx = 0) { const p = padPx / this.k; return [this.ox - p, this.oy - p, this.ox + this.W / this.k + p, this.oy + this.H / this.k + p]; }
  hexAt(px, py) {
    const [x, y] = this.s2w(px, py);
    const qf = (SQ3 / 3 * x - y / 3) / this.s, rf = (2 / 3 * y) / this.s;
    let xc = qf, zc = rf, yc = -xc - zc, rx = Math.round(xc), ry = Math.round(yc), rz = Math.round(zc);
    const dx = Math.abs(rx - xc), dy = Math.abs(ry - yc), dz = Math.abs(rz - zc);
    if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry;
    const i = this.key.get(rx + ',' + rz);
    return i === undefined ? -1 : i;
  }
  pxPerHex() { return this.s * SQ3 * this.k; }
  Rpx() { return this.s * this.k; }
  // ---- 视图 ----
  resize() {
    const r = this.cv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    // 手机（窄屏）上限 1.5：离屏缓存与分块面积减半左右，打开省 / 城市视图时不再卡顿一秒以上
    this.dpr = Math.min(window.devicePixelRatio || 1, r.width <= 720 ? 1.5 : 2);
    const W0 = this.W, H0 = this.H;
    this.W = r.width; this.H = r.height;
    // 保持视图中心不变；用户还没动过地图时重新适配全国
    if (W0 && H0 && (W0 !== this.W || H0 !== this.H)) {
      if (!this._touched) { this.cv.width = Math.round(r.width * this.dpr); this.cv.height = Math.round(r.height * this.dpr); this.home(); return; }
      this.ox += (W0 - this.W) / 2 / this.k; this.oy += (H0 - this.H) / 2 / this.k;
    }
    this.cv.width = Math.round(r.width * this.dpr); this.cv.height = Math.round(r.height * this.dpr);
    this.redraw();
  }
  fitWorld(x0, y0, x1, y1, pad = 30) {
    const k = Math.min((this.W - 2 * pad) / (x1 - x0), (this.H - 2 * pad) / (y1 - y0));
    if (!(k > 0) || !isFinite(k)) return;
    this.k = k; this.ox = (x0 + x1) / 2 - this.W / 2 / k; this.oy = (y0 + y1) / 2 - this.H / 2 / k;
    this.redraw();
  }
  // 手机竖屏：边距收窄，让大陆尽量占满宽度（南海诸岛看右下角附图）
  home() { const [x0, y0, x1, y1] = this.bounds; this.fitWorld(x0, y0, x1, y1, this.W <= 720 ? 4 : 30); }
  zoomAt(px, py, f) {
    const [wx, wy] = this.s2w(px, py);
    const kmin = Math.min(this.W / (this.bounds[2] - this.bounds[0]), this.H / (this.bounds[3] - this.bounds[1])) * 0.5;
    this.k = Math.max(kmin, Math.min(this.k * f, 0.0065)); // 最大约 Rpx 94
    this.ox = wx - px / this.k; this.oy = wy - py / this.k;
    this.requestFrame();
  }
  flyToHexes(list, maxPxPerHex = 60) {
    this._touched = true;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of list) { x0 = Math.min(x0, this.cx[i]); x1 = Math.max(x1, this.cx[i]); y0 = Math.min(y0, this.cy[i]); y1 = Math.max(y1, this.cy[i]); }
    if (!isFinite(x0)) return;
    const pad = this.s * 6;
    this.fitWorld(x0 - pad, y0 - pad, x1 + pad, y1 + pad, 40);
    const ph = this.pxPerHex(); if (ph > maxPxPerHex) this.zoomAt(this.W / 2, this.H / 2, maxPxPerHex / ph);
    this.redraw();
  }
  // ---- 绘制 ----
  // 内容变化：重建离屏画布
  redraw() { this._dirty = true; this.requestFrame(); }
  invalidate() { this.redraw(); }
  // 仅视图变化（平移/缩放/悬停）
  requestFrame() { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); }); }
  hexPath(ctx, i, scale = 1) {
    const sx = (this.cx[i] - this.ox) * this.k, sy = (this.cy[i] - this.oy) * this.k;
    const rr = this.s * this.k * scale;
    ctx.moveTo(sx + CX[0] * rr, sy + CY[0] * rr);
    for (let c = 1; c < 6; c++) ctx.lineTo(sx + CX[c] * rr, sy + CY[c] * rr);
    ctx.closePath();
  }
  visible(i, m = 2) {
    const sx = (this.cx[i] - this.ox) * this.k, sy = (this.cy[i] - this.oy) * this.k;
    const rr = this.s * this.k * m;
    return sx > -rr && sy > -rr && sx < this.W + rr && sy < this.H + rr;
  }
  _allOverlays() { return this.staticOverlays.length ? [...(this.overlays || []), ...this.staticOverlays] : (this.overlays || []); }
  _safeDraw(o, ctx) { try { ctx.save(); o.draw(ctx, this); } catch (e) { if (!o._warned) { console.warn('overlay failed', e); o._warned = true; } } finally { ctx.restore(); } }
  // 画底图（填充 + under 叠加 + 边界 + cache 叠加）到 ctx，使用当前 ox/oy/k/W/H
  _drawBase(ctx) {
    const big = this.pxPerHex();
    const sc = big > 6 ? 1.02 : 1.06; // 微微放大避免缝隙
    const vis = new Uint8Array(this.N);
    const rr = this.s * this.k * 2, W = this.W, H = this.H, k = this.k, ox = this.ox, oy = this.oy;
    for (let i = 0; i < this.N; i++) { const sx = (this.cx[i] - ox) * k, sy = (this.cy[i] - oy) * k; if (sx > -rr && sy > -rr && sx < W + rr && sy < H + rr) vis[i] = 1; }
    this._vis = vis;
    const tr = this.tileRenderer;
    let handled = false;
    if (tr) { try { handled = !!tr.drawBase(ctx, this); } catch (e) { if (!tr._warned) { console.warn('tileRenderer failed', e); tr._warned = true; } } }
    // 按颜色批量填充
    const buckets = new Map();
    if (!handled)
    for (let i = 0; i < this.N; i++) {
      if (!vis[i]) continue;
      const f = this.fill[i]; if (!f) continue;
      let b = buckets.get(f); if (!b) buckets.set(f, (b = [])); b.push(i);
    }
    // 一条路径里放太多重叠子路径时光栅化很慢：每 64 格一批
    for (const [color, list] of buckets) {
      ctx.fillStyle = color;
      for (let j = 0; j < list.length; j += 64) {
        ctx.beginPath(); const e = Math.min(list.length, j + 64);
        for (let q = j; q < e; q++) this.hexPath(ctx, list[q], sc);
        ctx.fill();
      }
    }
    const ovs = this._allOverlays();
    for (const o of ovs) if (o.under) this._safeDraw(o, ctx);
    const hl = this._highlight;
    if (hl) { // 暗化非高亮
      // 一条路径塞上万个重叠子路径时光栅化要 2 秒以上：改为每 64 格一批，用不透明色画进遮罩层，再按透明度整体叠上（批间重叠不会加深）
      const cw = ctx.canvas.width, ch = ctx.canvas.height;
      const mk = this._dimMask || (this._dimMask = document.createElement('canvas'));
      if (mk.width !== cw || mk.height !== ch) { mk.width = cw; mk.height = ch; }
      const m2 = mk.getContext('2d');
      m2.setTransform(1, 0, 0, 1, 0, 0); m2.clearRect(0, 0, cw, ch); m2.setTransform(ctx.getTransform());
      m2.fillStyle = 'rgb(5,10,18)';
      let n = 0; m2.beginPath();
      for (let i = 0; i < this.N; i++) {
        if (!vis[i] || !this.fill[i] || hl.has(i)) continue;
        this.hexPath(m2, i, sc);
        if (++n % 64 === 0) { m2.fill(); m2.beginPath(); }
      }
      m2.fill();
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = hl.dimAlpha ?? this.highlightAlpha ?? 0.55; ctx.drawImage(mk, 0, 0); ctx.restore(); // 高亮集合可带 dimAlpha（省视图 .4，同原作）
    }
    // 网格线（放大时）
    // 每格只画 3 条边（另 3 条由邻格画），用独立线段而不是闭合六边形：描边快一个数量级
    const rk = this.s * this.k;
    if (big > 14 && !(handled && tr.ownsGrid)) {
      ctx.beginPath();
      for (let i = 0; i < this.N; i++) {
        if (!vis[i] || !(this.g.land[i] > 0)) continue;
        const sx = (this.cx[i] - ox) * k, sy = (this.cy[i] - oy) * k;
        for (let d = 0; d < 3; d++) { const a = DIR_EDGE[d][0], b = DIR_EDGE[d][1]; ctx.moveTo(sx + CX[a] * rk, sy + CY[a] * rk); ctx.lineTo(sx + CX[b] * rk, sy + CY[b] * rk); }
      }
      ctx.strokeStyle = 'rgba(0,0,0,0.18)'; ctx.lineWidth = 0.6; ctx.lineCap = 'butt'; ctx.stroke();
    }
    // 边界
    if (handled && tr.drawBorders) { try { ctx.save(); tr.drawBorders(ctx, this); } catch (e) { console.warn('tile borders failed', e); } finally { ctx.restore(); } }
    for (const bs of this.borderSets) {
      if (bs.minPx && big < bs.minPx) continue;
      ctx.beginPath();
      for (let i = 0; i < this.N; i++) {
        if (!vis[i]) continue;
        const sx = (this.cx[i] - ox) * k, sy = (this.cy[i] - oy) * k;
        for (let d = 0; d < 6; d++) {
          const j = this.nb[i * 6 + d];
          if (j >= 0 && j < i && vis[j]) continue; // 每条边只画一次（无邻居的边总是检查）
          if (!bs.test(i, j)) continue;
          const a = DIR_EDGE[d][0], b = DIR_EDGE[d][1];
          ctx.moveTo(sx + CX[a] * rk, sy + CY[a] * rk);
          ctx.lineTo(sx + CX[b] * rk, sy + CY[b] * rk);
        }
      }
      ctx.strokeStyle = bs.color; ctx.lineWidth = typeof bs.width === 'function' ? bs.width(big) : bs.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.setLineDash(bs.dash || []); ctx.stroke(); ctx.setLineDash([]);
    }
    for (const o of ovs) if (o.cache && !o.under) this._safeDraw(o, ctx);
  }
  _buildCache() {
    const t0 = now();
    const margin = Math.round(Math.min(320, 0.4 * Math.max(this.W, this.H)));
    const Wc = Math.ceil(this.W + 2 * margin), Hc = Math.ceil(this.H + 2 * margin), dpr = this.dpr;
    let c = this._cache;
    if (!c) c = this._cache = { cv: document.createElement('canvas') };
    if (c.cv.width !== Math.round(Wc * dpr) || c.cv.height !== Math.round(Hc * dpr)) { c.cv.width = Math.round(Wc * dpr); c.cv.height = Math.round(Hc * dpr); c.ctx = null; }
    const ctx = c.ctx || (c.ctx = c.cv.getContext('2d'));
    const save = [this.ox, this.oy, this.W, this.H];
    c.k = this.k; c.ox = this.ox - margin / this.k; c.oy = this.oy - margin / this.k; c.W = Wc; c.H = Hc; c.dpr = dpr;
    this.ox = c.ox; this.oy = c.oy; this.W = Wc; this.H = Hc;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, Wc, Hc);
    try { this._drawBase(ctx); } finally { [this.ox, this.oy, this.W, this.H] = save; }
    this._dirty = false; this._lastBuild = now();
    this.stats.builds++; this.stats.lastBuildMs = Math.round(now() - t0);
  }
  // 离屏画布是否覆盖当前视口（只要求覆盖有内容的世界范围）
  _cacheCovers() {
    const c = this._cache; if (!c) return false;
    const [a0, b0, a1, b1] = this.allBounds;
    const vx0 = Math.max(this.ox, a0), vy0 = Math.max(this.oy, b0);
    const vx1 = Math.min(this.ox + this.W / this.k, a1), vy1 = Math.min(this.oy + this.H / this.k, b1);
    if (vx1 <= vx0 || vy1 <= vy0) return true; // 视口内没有内容
    const eps = 1 / this.k;
    return vx0 >= c.ox - eps && vy0 >= c.oy - eps && vx1 <= c.ox + c.W / c.k + eps && vy1 <= c.oy + c.H / c.k + eps;
  }
  draw() {
    const t0 = now();
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const c = this._cache;
    const zooming = c && !this._dirty && Math.abs(c.k - this.k) / this.k > 1e-9;
    if (zooming) {
      // 缩放中：只缩放已有的离屏画布预览，手势停下约 150 ms 后再重建一次；
      // 只有缩小到画布盖不住视口、且距上次重建超过 400 ms 时才中途重建
      clearTimeout(this._zoomTimer);
      if (!this._cacheCovers() && now() - this._lastBuild > 400) this._buildCache();
      else this._zoomTimer = setTimeout(() => { this._dirty = true; this.requestFrame(); }, 150);
    } else if (this._dirty || !c || c.dpr !== this.dpr || !this._cacheCovers()) this._buildCache();
    const C = this._cache;
    const f = this.k / C.k;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(C.cv, (C.ox - this.ox) * this.k, (C.oy - this.oy) * this.k, C.W * f, C.H * f);
    // 每帧叠加层
    for (const o of this._allOverlays()) if (!o.under && !o.cache) this._safeDraw(o, ctx);
    // 悬停 / 选中：柔和鎏金外晕 + 锐利描边
    if (this.selected >= 0) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.beginPath(); this.hexPath(ctx, this.selected, 1.03);
      ctx.strokeStyle = 'rgba(240, 213, 146, 0.42)'; ctx.lineWidth = 5.5; ctx.stroke();
      ctx.beginPath(); this.hexPath(ctx, this.selected, 1);
      ctx.strokeStyle = '#fff9e6'; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.restore();
    }
    if (this.hover >= 0 && this.hover !== this.selected) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.beginPath(); this.hexPath(ctx, this.hover, 1.02);
      ctx.fillStyle = 'rgba(245, 210, 122, 0.11)'; ctx.fill();
      ctx.strokeStyle = 'rgba(245, 210, 122, 0.32)'; ctx.lineWidth = 4.5; ctx.stroke();
      ctx.beginPath(); this.hexPath(ctx, this.hover, 1);
      ctx.strokeStyle = '#f5d27a'; ctx.lineWidth = 1.8; ctx.stroke();
      ctx.restore();
    }
    this.stats.frames++; this.stats.lastFrameMs = Math.round((now() - t0) * 10) / 10;
  }
  // ---- 事件 ----
  _bindEvents() {
    const cv = this.cv; let drag = null, moved = false;
    const pts = new Map();
    cv.addEventListener('pointerdown', (e) => { this._touched = true; cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]); drag = { x: e.offsetX, y: e.offsetY, ox: this.ox, oy: this.oy }; moved = false; });
    cv.addEventListener('pointermove', (e) => {
      if (pts.has(e.pointerId)) pts.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (pts.size === 2) { // 双指缩放
        const [[ax, ay], [bx, by]] = [...pts.values()];
        const d = Math.hypot(ax - bx, ay - by);
        if (this._pinch) this.zoomAt((ax + bx) / 2, (ay + by) / 2, d / this._pinch);
        this._pinch = d; moved = true; drag = null; return;
      }
      if (drag) {
        const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) { moved = true; cv.classList.add('dragging'); }
        if (moved) { this.ox = drag.ox - dx / this.k; this.oy = drag.oy - dy / this.k; this.requestFrame(); }
        return;
      }
      const i = this.hexAt(e.offsetX, e.offsetY);
      if (i !== this.hover) { this.hover = i; this.requestFrame(); }
      this.onHover && this.onHover(i, e);
    });
    const end = (e) => {
      pts.delete(e.pointerId); if (pts.size < 2) this._pinch = 0;
      if (drag && !moved && e.type === 'pointerup') { const i = this.hexAt(e.offsetX, e.offsetY); this.onClick && this.onClick(i, e); }
      if (pts.size === 0) { drag = null; cv.classList.remove('dragging'); }
      else if (pts.size === 1) { const [[x, y]] = [...pts.values()]; drag = { x, y, ox: this.ox, oy: this.oy }; }
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', () => { if (this.hover !== -1) { this.hover = -1; this.requestFrame(); } this.onHover && this.onHover(-1); });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); this._touched = true; this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    window.addEventListener('resize', () => this.resize());
    if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(cv);
  }
}
