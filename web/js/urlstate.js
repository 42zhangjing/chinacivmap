// 地址栏状态 + 分享 + 键盘操作（对应原作的 URL hash / Share / Controls）
//
// 地址栏：#lens=<id>&at=<x km>,<y km>,<zoom>&city=<adcode>&prov=<adcode>&hex=<i>&view=city|prov&layers=<keys|none>
//   lens 为默认（地形）时省略；layers 只在地图图层开关与默认不同时写（app.mapLayers.serialize()）。
//   at   = 地图中心的投影坐标（Albers，km，取整）+ zoom = log2(当前比例 / 全国适配比例)，两位小数。
//          所以同一链接在任何屏幕上框住的范围相同，zoom 0 = 全国。
//   视角 / 选中 / 视图的变化 push 一条历史（浏览器「后退」可撤销）；镜头移动 replace，350 ms 防抖。
//   载入时、popstate / hashchange 时把状态应用回去。#help… 开头的地址留给 help 模块。
// 键盘：WASD / 方向键按住平移（750 px/s）· + / - 缩放 ×1.5 · L / Shift L 切换精选视角 · R 资源图标开关
//       / 或 Ctrl/⌘ K 跳到搜索 · ? 操作说明 · 双击 / 双指连点 放大 ×2（第二下不再选中）。
//       Esc：本模块在捕获阶段只关自己的「操作说明」卡片；分享弹层登记进 main 的 Esc 栈（order 20）。
//
// 本模块给 app 增加：
//   app.share(anchorBtn?)  打开 / 关闭分享弹层（复制链接 / 下载 1600×900 PNG）；main 的 #btn-share 调用
//   app.showShortcuts() / app.openShortcuts()   打开 / 关闭操作说明卡片（main 的「?」按钮调用）
//   app.exportImage()      → Promise<Blob>：重新渲染当前视图 + 标题条
//   app.urlState = { serialize(), apply(hashString), write(push?), parse(hashString) }
// 本模块会读取（可选，若其他模块提供）：
//   app.openCity(ad) 或 app.mods.cityview.openCity(ad) / app.openProvince(ad, {fly}) / app.closeProvince() / app.provView.current
//   window 事件 'provview:change'、app.mapLayers.onChange、app.addEscLayer(order, isOpen, close)
//   app.currentView() → { view: 'city'|'prov'|null, city?, prov? }   （优先于本模块的 DOM 推断）
//   app.mapLayers.{items,get,toggle,serialize,apply,isDefault,onChange}（overlays 模块）
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const vis = (el) => !!el && !el.classList.contains('hidden');

let APP = null;
let applying = 0;           // >0：正在把地址应用到地图，不回写
let lastHash = null;        // 上次写入 / 应用的序列化结果
let timer = 0, pendingPush = false;
let tracked = { view: null, city: null, prov: null }; // 经 app.openCity / openProvince 记录
let userMoved = 0;
let ready = false;          // 启动时的地址已应用（之前不写，免得覆盖传入的链接）
let exporting = false;
let escLayered = false;     // main 提供 addEscLayer 时，分享弹层由 Esc 栈关闭          // 用户最近一次动地图的时间（避免延迟重放覆盖用户操作）

// ---------- 镜头 ----------
function homeK(m) {
  const [x0, y0, x1, y1] = m.bounds;
  return Math.min((m.W - 60) / (x1 - x0), (m.H - 60) / (y1 - y0));
}
function camera(m) {
  const cx = m.ox + m.W / 2 / m.k, cy = m.oy + m.H / 2 / m.k;
  const z = Math.log2(m.k / homeK(m));
  return [Math.round(cx / 1000), Math.round(cy / 1000), +z.toFixed(2)];
}
function setCamera(m, x, y, z) {
  const hk = homeK(m); if (!(hk > 0)) return;
  const k = Math.max(hk * 0.5, Math.min(hk * Math.pow(2, z), 0.0065)); // 与 map.js 的最大缩放一致
  // 中心限制在网格外接矩形内（手改或残缺的链接不会把镜头放到空白处）
  const [a0, b0, a1, b1] = m.allBounds || [-Infinity, -Infinity, Infinity, Infinity];
  const cx = Math.max(a0, Math.min(a1, x * 1000)), cy = Math.max(b0, Math.min(b1, y * 1000));
  m.k = k; m.ox = cx - m.W / 2 / k; m.oy = cy - m.H / 2 / k; m._touched = true;
  m.requestFrame();
}

// ---------- 当前视图（城市 / 省） ----------
// → { view: 'city'|'prov'|null, city?, prov? }；城市视图可叠在省视图上（两者都写进地址）
function currentView() {
  if (typeof APP.currentView === 'function') { try { const v = APP.currentView(); if (v) return v; } catch (e) { console.warn(e); } }
  const out = { view: null, city: null, prov: null };
  const pv = APP.provView?.current;
  if (pv != null) { out.prov = +pv; out.view = 'prov'; }
  else if (tracked.view === 'prov' && tracked.prov && !APP.provView) out.prov = tracked.prov, out.view = 'prov';
  // 城市视图在 #modal 里（cityview 模块）：标记 .cv-root + 按钮 data-cv-fly=<adcode>
  if (vis($('#modal'))) {
    const cv = $('#modal-body .cv-root');
    const ad = cv ? +($('[data-cv-fly]', cv)?.dataset.cvFly || cv.dataset.adcode || 0) : 0;
    if (ad) { out.city = ad; out.view = 'city'; }
  }
  return out;
}

function layersParam() {
  const ML = APP.mapLayers;
  if (!ML || typeof ML.isDefault !== 'function' || ML.isDefault()) return '';
  return ML.serialize() || 'none';
}

function serialize() {
  const m = APP.map; if (!m || !m.W) return '';
  const p = [];
  const L = APP.state.lens;
  if (L && !L.default) p.push('lens=' + encodeURIComponent(L.id).replace(/%3A/gi, ':'));
  p.push('at=' + camera(m).join(','));
  const v = currentView();
  if (v.city) p.push('city=' + v.city);
  if (v.prov) p.push('prov=' + v.prov);
  if (!v.view && m.selected >= 0 && vis($('#panel')) && APP.state.panelHex === m.selected) p.push('hex=' + m.selected);
  if (v.view) p.push('view=' + v.view);
  const ly = layersParam(); if (ly) p.push('layers=' + ly);
  // 模块追加的参数（排行榜 rank=、图例区间 band= 等）
  for (const x of APP.urlExtras || []) { try { const kv = x.serialize(); if (kv) p.push(...[].concat(kv)); } catch (e) { console.warn('urlstate: extra serialize', e); } }
  return p.join('&');
}
const sansCamera = (h) => (h || '').split('&').filter((s) => !s.startsWith('at=')).join('&');

export function parse(str) {
  const out = {};
  for (const kv of String(str || '').replace(/^#/, '').split('&')) {
    if (!kv) continue;
    const i = kv.indexOf('='); const k = i < 0 ? kv : kv.slice(0, i); let v = i < 0 ? '' : kv.slice(i + 1); try { v = decodeURIComponent(v); } catch { /* 残缺的 %xx：保留原文 */ }
    out[k] = v;
  }
  if (out.at) { const a = out.at.split(',').map(Number); out.at = a.length >= 3 && a.every(isFinite) ? a : null; }
  for (const k of ['city', 'prov', 'hex']) if (out[k] != null) { const n = parseInt(out[k], 10); out[k] = isFinite(n) ? n : null; }
  return out;
}

function write(forcePush) {
  clearTimeout(timer); timer = 0;
  if (applying || !ready || exporting) return;
  const h = serialize(); if (!h || h === lastHash) { pendingPush = false; return; }
  const push = (forcePush || pendingPush) && lastHash != null && sansCamera(h) !== sansCamera(lastHash);
  pendingPush = false; lastHash = h;
  const url = location.pathname + location.search + '#' + h;
  try { if (push) history.pushState(null, '', url); else history.replaceState(null, '', url); } catch (e) { /* 某些嵌入环境不允许 */ }
}
// kind: 'camera'（350 ms，replace）或 'state'（尽快，push）
function schedule(kind) {
  if (applying || !ready || exporting) return;
  if (kind === 'state') pendingPush = true;
  clearTimeout(timer);
  timer = setTimeout(() => write(false), kind === 'state' ? 60 : 350);
}

// ---------- 应用地址 ----------
function findLens(id) { return APP.LENSES.find((l) => l.id === id); }
async function apply(str, { initial = false } = {}) {
  if (/^#?help/.test(str || '')) return;
  const s = parse(str); const m = APP.map; if (!m) return;
  applying++;
  try {
    // 视角
    let L = s.lens ? findLens(s.lens) : null;
    // 启动时不存在、按需生成的视角（如「按排行指标上色」rank:…）：交给模块现建
    if (!L && s.lens && typeof APP.lensFactory === 'function') { try { L = await APP.lensFactory(s.lens); } catch (e) { console.warn('urlstate: lensFactory', e); } }
    if (!L && !initial) L = APP.LENSES.find((l) => l.default && l.available());
    if (L && APP.state.lens !== L && (typeof L.available !== 'function' || L.available())) await APP.setLens(L); // 不可用的视角（如宗教内容关闭时的信仰视角）不从地址恢复
    // 模块追加的参数（视角之后应用：图例区间依赖当前视角）
    for (const x of APP.urlExtras || []) { try { await x.apply(s, { initial }); } catch (e) { console.warn('urlstate: extra apply', e); } }
    // 地图图层开关（缺省 = 各图层默认值）
    const ML = APP.mapLayers;
    if (ML && typeof ML.apply === 'function') {
      if (s.layers != null) ML.apply(s.layers === 'none' || s.layers === '' ? [] : s.layers.split(','));
      else if (!initial && !ML.isDefault()) ML.apply(ML.items.filter((d) => d.default && d.available !== false).map((d) => d.key));
    }
    // 视图：先省后城（城市视图叠在省视图上）
    const cur = currentView();
    const wantCity = s.view === 'city' && s.city ? s.city : null;
    // 城市不在所给的省里时忽略 prov（否则同时打开两个不相干的视图，地址也写不回去）
    const wantProv = s.prov && !(wantCity && Math.floor(wantCity / 10000) * 10000 !== s.prov) ? s.prov : null;
    if (!wantCity && cur.city && vis($('#modal'))) APP.closeModal();
    if (!wantProv && cur.prov) { if (APP.closeProvince) APP.closeProvince(); tracked.view = null; }
    if (wantProv && cur.prov !== wantProv) {
      if (APP.openProvince) APP.openProvince(wantProv, { fly: !s.at });
      else APP.focusPlace({ kind: 'province', ad: wantProv });
      tracked = { view: 'prov', prov: wantProv, city: null };
    }
    if (wantCity && cur.city !== wantCity) {
      const open = APP.openCity || APP.mods?.cityview?.openCity;
      if (open) open(wantCity); else APP.focusPlace({ kind: 'city', ad: wantCity });
    } else if (!wantCity && s.city && !s.view) {
      APP.focusPlace({ kind: 'city', ad: s.city, noCityView: true });
    }
    // 单格
    if (!wantCity && !wantProv && s.hex != null && s.hex >= 0 && s.hex < APP.store.grid.count && APP.store.countyOfHex(s.hex)) {
      m.selected = s.hex; APP.showHexPanel(s.hex);
    } else if (!wantCity && !wantProv && s.hex == null && !s.city && vis($('#panel')) && !initial) APP.closePanel?.();
    // 镜头最后设：openCity / openProvince 可能先飞过去
    if (s.at) {
      const at = s.at; const t0 = performance.now();
      setCamera(m, at[0], at[1], at[2]); m.redraw();
      if (wantCity || wantProv || s.city) setTimeout(() => { if (userMoved < t0) { setCamera(m, at[0], at[1], at[2]); m.redraw(); } }, 700);
    }
  } catch (e) { console.warn('urlstate: apply failed', e); }
  finally {
    setTimeout(() => { applying--; if (!applying) { pendingPush = false; write(false); } }, s.at && (s.view || s.city) ? 760 : 30);
  }
}

// ---------- 等 main 启动完（默认视角已设好） ----------
function whenBooted() {
  return new Promise((res) => {
    const ld = $('#loading');
    const ok = () => !ld || ld.classList.contains('hidden');
    if (ok()) return res();
    const mo = new MutationObserver(() => { if (ok()) { mo.disconnect(); res(); } });
    mo.observe(ld, { attributes: true, attributeFilter: ['class'] });
    setTimeout(() => { mo.disconnect(); res(); }, 20000);
  });
}

// ---------- 提示 ----------
let toastEl = null, toastT = 0;
function toast(html) {
  if (!toastEl) { toastEl = document.createElement('div'); toastEl.id = 'us-toast'; toastEl.setAttribute('role', 'status'); document.body.appendChild(toastEl); }
  toastEl.innerHTML = html; toastEl.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), 1400);
}

// ---------- 平滑缩放 ----------
let zoomAnim = 0;
function easeZoom(px, py, f, ms = 220) {
  const m = APP.map; if (!m) return;
  cancelAnimationFrame(zoomAnim);
  m._touched = true; userMoved = performance.now();
  const t0 = performance.now(); let done = 0;
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / ms), e = ease(t);
    const want = Math.pow(f, e), inc = want / Math.pow(f, done); done = e;
    if (inc !== 1) m.zoomAt(px, py, inc);
    if (t < 1) zoomAnim = requestAnimationFrame(step);
  };
  zoomAnim = requestAnimationFrame(step);
}

// ---------- 键盘平移 ----------
const held = new Set(); let panRaf = 0, panT = 0;
const PAN_KEYS = { ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0], ArrowUp: [0, -1], KeyW: [0, -1], ArrowDown: [0, 1], KeyS: [0, 1] };
function panLoop() {
  const m = APP.map; const now = performance.now();
  const dt = Math.min(0.05, (now - panT) / 1000); panT = now;
  let dx = 0, dy = 0; for (const c of held) { const d = PAN_KEYS[c]; if (d) { dx += d[0]; dy += d[1]; } }
  if (m && (dx || dy)) {
    const n = Math.hypot(dx, dy) || 1, v = 750 * dt / n;
    m._touched = true; userMoved = now; m.ox += dx * v / m.k; m.oy += dy * v / m.k; m.requestFrame();
  }
  panRaf = held.size ? requestAnimationFrame(panLoop) : 0;
}

// ---------- 资源开关 ----------
function toggleResources() {
  const ML = APP.mapLayers;
  if (ML && typeof ML.toggle === 'function' && ML.items?.some((d) => d.key === 'resources')) {
    ML.toggle('resources'); toast(`资源图标：<b>${ML.get('resources') ? '开' : '关'}</b>`); return;
  }
  // 没有图层开关时：在「资源」视角与上一个视角之间切换
  const R = findLens('civ:resource');
  if (!R) return;
  if (APP.state.lens === R) { const back = toggleResources.prev || APP.LENSES.find((l) => l.default); if (back) APP.setLens(back); toast(`视角：${esc(back?.label || '')}`); }
  else { toggleResources.prev = APP.state.lens; APP.setLens(R); toast('视角：资源'); }
}

// ---------- 视角轮换 ----------
function cycleLens(dir) {
  const list = APP.LENSES.filter((l) => l.curated && l.available());
  if (!list.length) return;
  const i = list.indexOf(APP.state.lens);
  const L = list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length];
  APP.setLens(L);
  toast(`视角：<b>${esc(L.label)}</b> <small>${list.indexOf(L) + 1} / ${list.length}</small>`);
}

// ---------- 操作说明 ----------
let kbdEl = null;
function showShortcuts() {
  if (kbdEl) { closeShortcuts(); return; }
  closeShare();
  const k = (s) => `<kbd>${s}</kbd>`;
  const row = (keys, what) => `<div class="us-kr"><span class="us-kk">${keys}</span><span>${what}</span></div>`;
  kbdEl = document.createElement('div');
  kbdEl.id = 'us-keys'; kbdEl.setAttribute('role', 'dialog'); kbdEl.setAttribute('aria-modal', 'true'); kbdEl.setAttribute('aria-label', '操作说明');
  kbdEl.innerHTML = `<div class="us-card" tabindex="-1">
    <button class="us-x" type="button" aria-label="关闭">×</button>
    <h2><span class="us-q">?</span>操作说明</h2>
    <div class="us-cols">
      <section><h3>移动</h3>
        ${row('拖动', '平移地图')}
        ${row(`${k('←')}${k('↑')}${k('→')}${k('↓')}`, '平移（按住）')}
        ${row(`${k('W')}${k('A')}${k('S')}${k('D')}`, '平移（按住）')}
        ${row(`滚轮 ${k('+')}${k('−')}`, '缩放')}
        ${row('双击', '在该处放大一级')}
        ${row('双指', '捏合缩放、拖动平移')}
        ${row(k('0'), '回到全国')}
      </section>
      <section><h3>探索</h3>
        ${row('点城市', '打开城市视图')}
        ${row('点陆地', '打开所在省份')}
        ${row(`${k('/')} 或 ${k('Ctrl')}${k('K')}`, '搜索城市 / 省 / 县')}
        ${row(`${k('L')} / ${k('Shift')}${k('L')}`, '下一个 / 上一个视角')}
        ${row(k('R'), '资源图标 开 / 关')}
        ${row(k('T'), '切换 日光 / 华灯夜色 / 青铜古舆 主题')}
        ${row(k('M'), '动态微动效（高铁流光 / 奇观星辉）开 / 关')}
      </section>
      <section><h3>面板</h3>
        ${row(k('?'), '本说明')}
        ${row(k('Esc'), '依次关闭：本说明 → 窗口 → 搜索 → 分享 → 视角选择 → 抽屉 → 面板')}
        ${row('🔗 分享', '复制本视图链接 / 下载图片')}
      </section>
    </div>
    <p class="us-foot">每个数字都来自公开数据（<span class="link" data-us-help="sources">数据来源</span>）。地址栏始终记录当前视图：视角、位置、缩放与打开的城市，复制即可重开同一画面。<span class="link" data-us-help="intro">完整说明 →</span></p>
  </div>`;
  document.body.appendChild(kbdEl);
  kbdEl.addEventListener('click', (e) => {
    if (e.target === kbdEl || e.target.closest('.us-x')) { closeShortcuts(); return; }
    const h = e.target.closest('[data-us-help]'); if (h && APP.openHelp) { closeShortcuts(); APP.openHelp(h.dataset.usHelp); }
  });
  kbdPrevFocus = document.activeElement;
  kbdEl.addEventListener('keydown', (e) => { // 焦点锁：Tab / Shift+Tab 在弹窗内循环
    if (e.key !== 'Tab') return;
    const f = [...kbdEl.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"]), .link[data-us-help]')].filter((x) => x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || !kbdEl.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  kbdEl.querySelectorAll('.link[data-us-help]').forEach((x) => { x.tabIndex = 0; x.setAttribute('role', 'link'); });
  $('.us-card', kbdEl).focus({ preventScroll: true });
  APP.announce?.('操作说明已打开，按 Esc 关闭');
}
let kbdPrevFocus = null;
function closeShortcuts() {
  if (!kbdEl) return;
  kbdEl.remove(); kbdEl = null;
  // 关闭后把焦点还给打开前的元素
  if (kbdPrevFocus && document.contains(kbdPrevFocus)) { try { kbdPrevFocus.focus({ preventScroll: true }); } catch { /* */ } }
  kbdPrevFocus = null;
}

// ---------- 分享 ----------
let shareEl = null, shareBtn = null;
function shareUrl() { write(false); return location.href; }
function share(anchor) {
  if (shareEl) { closeShare(); return; }
  if (anchor && anchor.getBoundingClientRect) shareBtn = anchor;
  else shareBtn = $('#btn-share') || shareBtn;
  closeShortcuts();
  const url = shareUrl();
  shareEl = document.createElement('div'); shareEl.id = 'us-share'; shareEl.setAttribute('role', 'dialog'); shareEl.setAttribute('aria-label', '分享此视图');
  shareEl.innerHTML = `<div class="us-sh-t">分享此视图</div>
    <button class="us-sh-i" type="button" data-act="copy"><span class="us-ic">🔗</span><span><b>复制链接</b><small>打开后回到同一视角、位置与缩放</small></span></button>
    <button class="us-sh-i" type="button" data-act="png"><span class="us-ic">🖼️</span><span><b>下载图片</b><small>1600×900 PNG，附标题条</small></span></button>
    <div class="us-sh-st" aria-live="polite"></div>
    <input class="us-sh-url hidden" type="text" readonly value="${esc(url)}" aria-label="本视图链接">`;
  document.body.appendChild(shareEl);
  place();
  const st = $('.us-sh-st', shareEl), inp = $('.us-sh-url', shareEl);
  shareEl.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'copy') {
      const u = shareUrl(); inp.value = u;
      let ok = false;
      try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(u); ok = true; } } catch (err) { /* 回退 */ }
      if (!ok) { inp.classList.remove('hidden'); inp.focus(); inp.select(); try { ok = document.execCommand('copy'); } catch (err) { ok = false; } }
      st.textContent = ok ? '✓ 链接已复制' : '无法自动复制，请手动复制下面的链接';
      if (!ok) { inp.classList.remove('hidden'); inp.select(); }
    } else {
      b.disabled = true; st.textContent = '正在生成图片…';
      try {
        const blob = await exportImage();
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `中华文明地图-${(APP.state.lens?.label || '地图').replace(/[\\/:*?"<>|\s]+/g, '')}.png`;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        st.textContent = '✓ 图片已下载';
      } catch (err) { console.warn(err); st.textContent = '生成图片失败：' + (err.message || err); }
      finally { b.disabled = false; }
    }
  });
  function place() {
    const W = Math.min(300, window.innerWidth - 16);
    shareEl.style.width = W + 'px';
    const r = shareBtn?.getBoundingClientRect();
    const left = r ? Math.max(8, Math.min(window.innerWidth - W - 8, r.right - W)) : window.innerWidth - W - 8;
    shareEl.style.left = left + 'px'; shareEl.style.top = ((r ? r.bottom : 48) + 6) + 'px';
  }
  shareBtn?.classList.add('on'); shareBtn?.setAttribute('aria-expanded', 'true');
  $('.us-sh-i', shareEl)?.focus({ preventScroll: true });
}
function closeShare() { if (shareEl) { shareEl.remove(); shareEl = null; shareBtn?.classList.remove('on'); shareBtn?.setAttribute('aria-expanded', 'false'); } }

// ---------- 导出图片 ----------
function bgColor() {
  for (const el of [$('#stage'), $('#map'), document.body]) {
    if (!el) continue; const c = getComputedStyle(el).backgroundColor;
    if (c && c !== 'transparent' && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(c)) return c;
  }
  return '#0d2a47';
}
function viewCaption() {
  const v = currentView(), S = APP.store, m = APP.map;
  const civ = S.layers.civ;
  if (v.view === 'city' && v.city) { const c = civ?.cities?.find((x) => x.adcode === v.city); return (c?.name || S.cityName?.(v.city) || '') + ' · 城市视图'; }
  if (v.view === 'prov' && v.prov) return (S.provName?.(v.prov) || '') + ' · 省视图';
  if (m.selected >= 0 && vis($('#panel'))) { const c = S.countyOfHex(m.selected); if (c) return [S.provName(c.prov), c.name].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '); }
  return '';
}
export const DISCLAIMER = '本项目为数据可视化演示，地图不作为国界划定依据。本图为统计数据可视化示意图，非地图审核成品，国界线与行政区划以国家标准地图为准';
export async function exportImage(W = 1600, H = 900, opts = {}) {
  const m = APP.map; if (!m) throw new Error('地图未就绪');
  const STRIP = 98, MH = H - STRIP;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const o = out.getContext('2d');
  o.fillStyle = bgColor(); o.fillRect(0, 0, W, MH);
  // 1) 按导出尺寸重新渲染当前视图（同一中心；当前可见范围完整装进去）
  let rendered = false;
  const save = { ctx: m.ctx, W: m.W, H: m.H, dpr: m.dpr, ox: m.ox, oy: m.oy, k: m.k, hover: m.hover };
  try {
    const off = document.createElement('canvas'); off.width = W; off.height = MH;
    const cx = m.ox + m.W / 2 / m.k, cy = m.oy + m.H / 2 / m.k;
    const k = m.k * Math.min(W / m.W, MH / m.H);
    m.ctx = off.getContext('2d'); m.W = W; m.H = MH; m.dpr = 1; m.k = k; m.ox = cx - W / 2 / k; m.oy = cy - MH / 2 / k; m.hover = -1;
    exporting = true; m._dirty = true; m.draw();
    o.drawImage(off, 0, 0); rendered = true;
  } catch (e) { console.warn('urlstate: off-screen render failed, falling back to screen copy', e); }
  finally {
    Object.assign(m, save); exporting = false; m._dirty = true; m.requestFrame();
  }
  if (!rendered) { // 回退：直接拷贝屏幕上的画布（等比装入）
    const cv = m.cv, f = Math.min(W / cv.width, MH / cv.height), w = cv.width * f, h = cv.height * f;
    o.drawImage(cv, (W - w) / 2, (MH - h) / 2, w, h);
  }
  // 1b) 南海诸岛附图（与屏幕版相同：右下角，十段线完整），版式参照自然资源部标准地图
  const ss = APP.southsea;
  if (ss?.renderInset) {
    const iw = Math.round(W * 0.17), ih = Math.round(iw * ss.insetAspect()), ix = W - iw - 22, iy = MH - ih - 22;
    o.save();
    o.fillStyle = 'rgba(0,0,0,0.45)'; o.fillRect(ix - 3, iy - 3, iw + 6, ih + 6);
    o.translate(ix, iy); o.beginPath(); o.rect(0, 0, iw, ih); o.clip();
    ss.renderInset(o, iw, { lineScale: 1.6 });
    o.restore();
    o.strokeStyle = '#c9a45c'; o.lineWidth = 2; o.strokeRect(ix, iy, iw, ih);
    const tl = '南海诸岛'; o.font = '700 17px "Noto Serif SC", "Songti SC", "SimSun", serif';
    const tw = o.measureText(tl).width + 16, th = 26;
    o.fillStyle = 'rgba(10,20,32,0.92)'; o.fillRect(ix + iw - tw, iy + ih - th, tw, th);
    o.strokeStyle = '#c9a45c'; o.lineWidth = 1.5; o.strokeRect(ix + iw - tw, iy + ih - th, tw, th);
    o.fillStyle = '#f3e7c4'; o.textBaseline = 'middle'; o.textAlign = 'center'; o.fillText(tl, ix + iw - tw / 2, iy + ih - th / 2 + 1);
  }
  // 2) 标题条
  const g = o.createLinearGradient(0, MH, 0, H); g.addColorStop(0, '#24364a'); g.addColorStop(1, '#131e2a');
  o.fillStyle = g; o.fillRect(0, MH, W, STRIP);
  o.fillStyle = '#c9a45c'; o.fillRect(0, MH, W, 1.5);
  await document.fonts?.ready?.catch?.(() => {});
  const serif = '"Noto Serif SC", "Songti SC", "SimSun", serif', sans = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  o.textBaseline = 'middle';
  // 徽记
  const ex = 40, ey = MH + 36;
  o.beginPath(); for (let c = 0; c < 6; c++) { const a = Math.PI / 180 * (60 * c - 30); o[c ? 'lineTo' : 'moveTo'](ex + Math.cos(a) * 20, ey + Math.sin(a) * 20); } o.closePath();
  o.fillStyle = '#7a2b22'; o.fill(); o.lineWidth = 2; o.strokeStyle = '#ecd08e'; o.stroke();
  o.fillStyle = '#ecd08e'; o.font = `700 18px ${serif}`; o.textAlign = 'center'; o.fillText('华', ex, ey + 1);
  o.textAlign = 'left';
  o.fillStyle = '#ecd08e'; o.font = `700 28px ${serif}`;
  const title = '中华文明地图'; o.fillText(title, 72, ey - 1);
  let x = 72 + o.measureText(title).width + 22;
  const L = APP.state.lens, vc = viewCaption();
  const thName = APP.tiles?.theme === 'night' ? '华灯夜色' : APP.tiles?.theme === 'parchment' ? '青铜古舆' : '';
  const sub = [L ? `视角：${L.label}` : '', thName, vc].filter(Boolean).join('　·　');
  o.fillStyle = '#efe4c6'; o.font = `500 19px ${serif}`;
  o.fillText(sub, x, ey - 9);
  o.fillStyle = '#b9ab88'; o.font = `13px ${sans}`;
  o.fillText('真实公开数据 · 25 km 六边形（格内数值多为县 / 市统计按规则摊分，不是实测）', x, ey + 15);
  o.textAlign = 'right'; o.fillStyle = '#b9ab88'; o.font = `14px ${sans}`;
  o.fillText(opts.host || (location.host + location.pathname).replace(/\/index\.html$/, '/').replace(/\/$/, ''), W - 24, ey - 9);
  o.fillStyle = '#8f8468'; o.font = `12px ${sans}`;
  o.fillText(new Date().toISOString().slice(0, 10), W - 24, ey + 15);
  // 合规声明（页脚）
  o.fillStyle = 'rgba(255,255,255,0.08)'; o.fillRect(0, H - 26, W, 26);
  o.textAlign = 'center'; o.fillStyle = '#d8cba6'; o.font = `13px ${sans}`;
  o.fillText(DISCLAIMER, W / 2, H - 13);
  return await new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error('toBlob 返回空'))), 'image/png'));
}

// ---------- 键盘 ----------
function isTyping(t) { return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); }
function onKeyDown(e) {
  const t = e.target;
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'Escape') {
    if (kbdEl) { closeShortcuts(); return stop(); }
    if (vis($('#search-results')) || isTyping(t)) return; // 搜索交给 main
    if (shareEl && !escLayered) { closeShare(); return stop(); } // 有 Esc 栈时分享由 main 按顺序关
    return;
  }
  if (e.altKey) return;
  // Ctrl/⌘ K：任何时候都跳到搜索
  if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyK' || e.key === 'k' || e.key === 'K')) { const s = $('#search'); if (s) { closeShortcuts(); closeShare(); s.focus(); s.select(); stop(); } return; }
  if (e.ctrlKey || e.metaKey) return;
  if (isTyping(t)) return;
  if (t && t.closest && t.closest('#us-share, #more-lenses, .ex-picker, [role="slider"]')) return;
  const modalOpen = vis($('#modal')) || !!$('#help-splash');
  if (e.key === '?' || e.key === '？' || (e.code === 'Slash' && e.shiftKey)) { if ($('#help-splash')) return; showShortcuts(); return stop(); }
  if (kbdEl) return; // 说明打开时其它键不动地图
  if (modalOpen) return;
  const m = APP.map; if (!m) return;
  if (e.key === '/' || e.key === '、') { const s = $('#search'); if (s) { s.focus(); s.select(); stop(); } return; }
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') { easeZoom(m.W / 2, m.H / 2, 1.5); return stop(); }
  if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') { easeZoom(m.W / 2, m.H / 2, 1 / 1.5); return stop(); }
  if (PAN_KEYS[e.code] && !e.shiftKey) {
    e.preventDefault();
    if (!held.has(e.code)) { held.add(e.code); if (!panRaf) { panT = performance.now(); panRaf = requestAnimationFrame(panLoop); } }
    return;
  }
  // 0：回到全国（help.js 在 urlstate 存在时不再处理键盘）
  if (e.key === '0' || e.code === 'Numpad0') { if (typeof m.home === 'function') m.home(); else if (APP.goHome) APP.goHome(); return stop(); }
  if (e.code === 'KeyL') { if (!e.repeat) cycleLens(e.shiftKey ? -1 : 1); return stop(); }
  if (e.code === 'KeyR' && !e.shiftKey) { if (!e.repeat) toggleResources(); return stop(); }
}
function onKeyUp(e) { if (held.delete(e.code) && !held.size) { cancelAnimationFrame(panRaf); panRaf = 0; } }

// ---------- 双击 / 连点放大 ----------
function wrapClicks(m) {
  const orig = m.onClick;
  let last = null;
  m.onClick = (i, e) => {
    const now = performance.now(), x = e?.offsetX ?? 0, y = e?.offsetY ?? 0;
    if (last && now - last.t < 320 && Math.hypot(x - last.x, y - last.y) < 24) {
      // 第二下不再选中；鼠标双击的放大由 main 的 dblclick 处理，触屏在这里放大
      last = null; if (e?.pointerType === 'touch' || e?.pointerType === 'pen') { touchZoomAt = now; easeZoom(x, y, 2, 260); } return;
    }
    last = { t: now, x, y };
    return orig && orig.call(m, i, e);
  };
  // 有的浏览器在触屏连点后还会发 dblclick：本模块刚放大过就拦下 main 的 dblclick（捕获阶段先于它）
  let touchZoomAt = -1e9;
  m.cv.addEventListener('dblclick', (e) => { if (performance.now() - touchZoomAt < 600) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  const mark = () => { userMoved = performance.now(); };
  m.cv.addEventListener('pointerdown', mark); m.cv.addEventListener('wheel', mark, { passive: true });
}

// 镜头 / 选中变化 → 写地址（包装实例的 draw，不改 map.js）
function watchMap(m) {
  const draw = m.draw.bind(m);
  let pk = m.k, pox = m.ox, poy = m.oy, psel = m.selected;
  m.draw = function () {
    draw();
    if (exporting) return;
    if (this.selected !== psel) { psel = this.selected; schedule('state'); }
    if (this.k !== pk || this.ox !== pox || this.oy !== poy) { pk = this.k; pox = this.ox; poy = this.oy; schedule('camera'); }
  };
}

// ---------- 安装 ----------
export async function install(app) {
  APP = app;
  if (!document.querySelector('link[data-mod="urlstate"]')) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'css/urlstate.css'; link.dataset.mod = 'urlstate';
    document.head.appendChild(link);
  }
  app.share = share; app.showShortcuts = showShortcuts; app.openShortcuts = showShortcuts; app.exportImage = exportImage;
  app.urlState = { serialize, parse, apply: (h) => apply(h), write: (push) => write(!!push), schedule: (kind) => schedule(kind || 'state') };

  // 记录经 app 打开的城市 / 省视图（模块可能晚于本模块定义这些函数：启动后再包一次）
  const wrapOpeners = () => {
    for (const [fn, view] of [['openCity', 'city'], ['openProvince', 'prov']]) {
      const f = app[fn]; if (typeof f !== 'function' || f.__us) continue;
      const w = function (ad, ...rest) { tracked = { view, city: view === 'city' ? +ad : null, prov: view === 'prov' ? +ad : null }; const r = f.call(this, ad, ...rest); schedule('state'); return r; };
      w.__us = true; app[fn] = w;
    }
    const fp = app.focusPlace;
    if (typeof fp === 'function' && !fp.__us) {
      const w = (h) => { const r = fp(h); if (h?.kind === 'city' && !h.noCityView) tracked = { view: 'city', city: h.ad, prov: null }; else if (h?.kind === 'province') tracked = { view: 'prov', prov: h.ad, city: null }; schedule('state'); return r; };
      w.__us = true; app.focusPlace = w;
    }
  };
  wrapOpeners();

  window.addEventListener('keydown', onKeyDown, true); // 捕获阶段：先于 main 的 Esc 栈与 help 的快捷键
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', () => { held.clear(); });
  document.addEventListener('pointerdown', (e) => {
    if (shareEl && !shareEl.contains(e.target) && !(shareBtn && shareBtn.contains(e.target))) closeShare();
  }, true);
  window.addEventListener('resize', () => { if (shareEl) { closeShare(); } });

  // 分享按钮：main 的 #btn-share 调 app.share(btn)；旧版页面没有时自己加一个
  shareBtn = $('#btn-share');
  if (!shareBtn) {
    shareBtn = app.topButtons('分享', '分享此视图：复制链接 / 下载图片', () => share(), '🔗');
  }
  shareBtn.setAttribute('aria-haspopup', 'dialog'); shareBtn.setAttribute('aria-expanded', 'false');
  // Esc 栈（main）：分享 = 20
  if (typeof app.addEscLayer === 'function') { app.addEscLayer(20, () => !!shareEl, closeShare); escLayered = true; }
  window.addEventListener('provview:change', () => schedule('state'));
  if (app.mapLayers?.onChange) app.mapLayers.onChange.push(() => schedule('state'));

  app.onLensChange.push(() => schedule('state'));
  if (app.map) { wrapClicks(app.map); watchMap(app.map); }
  for (const sel of ['#modal', '#panel']) {
    const el = $(sel); if (!el) continue;
    new MutationObserver(() => {
      if (sel === '#modal' && !vis(el) && tracked.view === 'city') tracked.view = null;
      schedule('state');
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  }
  const mb = $('#modal-body'); if (mb) new MutationObserver(() => schedule('state')).observe(mb, { childList: true });

  const onNav = () => {
    const h = location.hash.replace(/^#/, '');
    if (/^help/.test(h) || h === lastHash) return;
    lastHash = h; apply(h);
  };
  window.addEventListener('popstate', onNav);
  window.addEventListener('hashchange', onNav);

  // main 在所有模块安装后才设默认视角：等它完成再应用地址
  whenBooted().then(async () => {
    wrapOpeners();
    const h = location.hash.replace(/^#/, '');
    ready = true;
    if (h && !/^help/.test(h)) { lastHash = h; await apply(h, { initial: true }); }
    else lastHash = serialize();
  });
}
