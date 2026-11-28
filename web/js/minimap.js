// 小地图（左下角）：全国缩略图（按当前地图颜色，跟随视角）+ 视口框；点击 / 拖动移动镜头。
// 缩略图只在视角或地图内容变化时重画（防抖），视口框只在镜头移动时重画。手机上收进左下角圆形按钮。
// 本模块给 app 增加：app.minimap = { repaint() }（地图配色在别处改变后可调用）。样式在 css/toolbar.css。
const OCEAN_BY_THEME = { day: '#0d2a47', night: '#05111f', parchment: '#b6ab93' };
const W_CSS = 230;
let APP = null, map = null, wrap = null, cv = null, ctx = null, thumb = null, scale = 1, dpr = 1;
let lastBox = '', thumbTimer = 0;

function fallbackColor(i) {
  // 地图没有逐格填充色时（例如地形由贴图模块绘制），用 civ 地形类别色
  const CL = APP.mods.civlenses, t = APP.store.layers.civ?.hex?.terrain?.[i];
  return (t && CL?.TERRAIN?.[t]?.[1]) || null;
}
function paintThumb() {
  const [x0, y0, x1, y1] = map.allBounds;
  const w = W_CSS, h = Math.round(W_CSS * (y1 - y0) / (x1 - x0));
  scale = w / (x1 - x0);
  dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.width = w + 'px'; cv.style.height = h + 'px'; }
  if (!thumb) thumb = document.createElement('canvas');
  thumb.width = cv.width; thumb.height = cv.height;
  const t = thumb.getContext('2d'); t.setTransform(dpr, 0, 0, dpr, 0, 0);
  const th = APP?.tiles?.theme || 'day';
  const useGround = APP?.state?.lens?.id === 'civ:terrain' && APP?.tiles?.groundColor;
  t.fillStyle = OCEAN_BY_THEME[th] || OCEAN_BY_THEME.day; t.fillRect(0, 0, w, h);
  const s = map.s * Math.sqrt(3) * scale; // 一格宽（css px）
  const hh = map.s * 1.6 * scale;
  const buckets = new Map();
  for (let i = 0; i < map.N; i++) {
    let c = useGround ? APP.tiles.groundColor(i) : map.fill[i];
    if (!c) c = fallbackColor(i);
    if (!c) continue;
    let b = buckets.get(c); if (!b) buckets.set(c, (b = [])); b.push(i);
  }
  for (const [c, list] of buckets) {
    t.fillStyle = c; t.beginPath();
    for (const i of list) t.rect((map.cx[i] - x0) * scale - s / 2, (map.cy[i] - y0) * scale - hh / 2, s + 0.35, hh + 0.35);
    t.fill();
  }
  lastBox = ''; paintView();
}
function paintView() {
  if (!thumb || wrap.offsetParent === null) return;
  const [x0, y0] = map.allBounds;
  const vx = (map.ox - x0) * scale, vy = (map.oy - y0) * scale, vw = map.W / map.k * scale, vh = map.H / map.k * scale;
  const key = [vx, vy, vw, vh].map((v) => v.toFixed(1)).join(',');
  if (key === lastBox) return; lastBox = key;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(thumb, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 3; ctx.strokeRect(vx, vy, vw, vh);
  ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = 1.5; ctx.strokeRect(vx, vy, vw, vh);
}
const repaintSoon = () => { clearTimeout(thumbTimer); thumbTimer = setTimeout(paintThumb, 250); };
function jump(e) {
  const r = cv.getBoundingClientRect(); const [x0, y0] = map.allBounds;
  const wx = x0 + (e.clientX - r.left) / scale, wy = y0 + (e.clientY - r.top) / scale;
  map._touched = true; map.ox = wx - map.W / 2 / map.k; map.oy = wy - map.H / 2 / map.k; map.requestFrame();
}

export async function install(app) {
  APP = app; map = app.map; if (!map) return;
  wrap = document.createElement('div'); wrap.id = 'minimap'; wrap.className = 'panel';
  wrap.innerHTML = '<canvas aria-label="全国小地图：点击或拖动移动视图"></canvas>';
  // 桌面版：右上角 × 隐藏小地图，隐藏后左下角 🗺 按钮恢复（记住选择）
  wrap.insertAdjacentHTML('beforeend', '<button class="mm-x" type="button" title="隐藏小地图" aria-label="隐藏小地图">×</button>');
  const MMK = 'chinaciv:minimapOff'; try { if (localStorage.getItem(MMK) === '1') document.body.classList.add('mm-off'); } catch { /* */ }
  const setOff = (on) => { document.body.classList.toggle('mm-off', on); try { localStorage.setItem(MMK, on ? '1' : '0'); } catch { /* */ } lastBox = ''; paintView(); };
  wrap.querySelector('.mm-x').onclick = () => setOff(true);
  const tog = document.createElement('button'); tog.id = 'minimap-toggle'; tog.className = 'icon-btn'; tog.title = '小地图'; tog.setAttribute('aria-label', '小地图'); tog.textContent = '🗺';
  const stage = document.getElementById('stage'); stage.appendChild(wrap); stage.appendChild(tog);
  cv = wrap.querySelector('canvas'); ctx = cv.getContext('2d');
  tog.onclick = () => { if (window.innerWidth > 720) { setOff(false); return; } document.body.classList.toggle('mm-open'); tog.classList.toggle('on'); lastBox = ''; paintView(); };
  let drag = false;
  cv.addEventListener('pointerdown', (e) => { drag = true; cv.setPointerCapture(e.pointerId); jump(e); e.preventDefault(); });
  cv.addEventListener('pointermove', (e) => { if (drag) jump(e); });
  const end = () => { drag = false; };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  // 镜头移动 → 重画视口框；内容变化 → 防抖重画缩略图
  const draw0 = map.draw.bind(map); map.draw = function () { draw0(); paintView(); };
  const redraw0 = map.redraw.bind(map); map.redraw = function () { redraw0(); repaintSoon(); };
  app.onLensChange.push(() => repaintSoon());
  if (Array.isArray(app.tiles?.onThemeChange)) app.tiles.onThemeChange.push(() => repaintSoon());
  window.addEventListener('resize', () => { lastBox = ''; repaintSoon(); });
  app.minimap = { repaint: paintThumb };
  repaintSoon();
}
