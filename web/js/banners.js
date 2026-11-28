import { noFaith } from './prefs.js';
// 城市旗标（屏幕空间，每帧从缓存精灵贴图）+ 省名（画进离屏缓存，沿省域长轴旋转、字距拉开）。
//
// 旗标：左侧人口胶囊（底色 = 城市主导城区颜色），中间市名（衬线粗体），右侧主导城区图标圆章。
//   放大后（Rpx > 12）视口内最大的几座城市、悬停 / 选中的城市多一行六项产出，再往上一条城市名片小旗。
//   缩放分级：人口门槛随缩放下降 + 按屏幕面积的数量上限 + 碰撞避让（大城市优先）。
//   点击旗标 → app.openCity(adcode)（城市视图模块提供；没有时退到 app.focusPlace）。
// 省名：每个省级单位一条，锚点取离省界最远的格，方向取格中心的主成分轴（近圆形省份水平；
//   竖长省份竖排），字号取能放进省内的最大值（上限 110 px）；中等缩放可见，放大后淡出。
//   点击省名 → app.openProvince(adcode)（省视图模块提供；没有时退到 app.focusPlace）。
//
// 本模块给 app 增加：
//   app.banners = { redraw(), hitTest(px, py) → {kind:'city'|'province', ad} | null, provLabels() → 当前可见省名 [{ad,px,a}],
//                   boxes() → 当前帧旗标屏幕框 [{ad,x0,y0,x1,y1}], DISTRICT, dominantDistrict(city) }
//   约定读取（其它模块可选提供）：app.openCity(ad)、app.openProvince(ad)、
//   app.selectedCity（当前选中城市 adcode）、app.state.cityView（城市视图打开时为其 adcode → 其它旗标淡到 35%）、
//   app.tiles（存在时不再画旗标下方的城市小圆点，由城市地块代替）。

const TAU = Math.PI * 2;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const SERIF = '"Noto Serif SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif';
const SANS = 'system-ui,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
const EMOJI = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';

// 城区颜色 / 图标（与城市视图一致）
export const DISTRICT = {
  government: ['🏛️', '#b8503a', '政府广场'], campus: ['🎓', '#3d7fd6', '学院'], industrial: ['🏭', '#d9822b', '工业区'],
  commercial: ['💰', '#c9a03a', '商业中心'], harbor: ['⚓', '#2ba6b8', '港口'], theater: ['🎭', '#9a5fd0', '剧院广场'],
  holySite: ['🛕', '#a993d8', '圣地'], aerodrome: ['✈️', '#7d8ea3', '航空港'], dam: ['💧', '#3f8fd0', '水坝'],
  entertainment: ['🎡', '#5fae45', '娱乐区'], neighborhood: ['🏘️', '#a8754c', '社区'],
};
const NO_DISTRICT = ['🏙️', '#6f7b8a', '城市'];
// 城市类型小旗：没有简短名片时按主导城区类型（规则见 civ.districtRules）
const TAB = { campus: '学府城市', industrial: '工业城市', harbor: '港口城市', theater: '文化名城', holySite: '宗教圣地', dam: '水电城市', commercial: '商贸城市', entertainment: '旅游城市', aerodrome: '航空枢纽', neighborhood: '人口大城', government: '行政中心' };
const YIELDS = [['food', '🌾', '#9bd36a'], ['production', '⚙️', '#e0894a'], ['gold', '🪙', '#f0c75a'], ['science', '🧪', '#6fc0ea'], ['culture', '🎭', '#c08ce0'], ['faith', '🙏', '#e8dcb4']];
// 「政府广场 / 社区」几乎每个大城市都有，不代表特色：主导城区优先取其它类型
export function dominantDistrict(c) {
  const ds = c?.districts || [];
  return ds.find((d) => d.type !== 'government' && d.type !== 'neighborhood' && DISTRICT[d.type]) || ds.find((d) => DISTRICT[d.type]) || null;
}

function shortCity(n) {
  let s = n.replace(/特别行政区$/, '');
  if (s.length > 2) s = s.replace(/(市|地区|盟)$/, '');
  if (s.length > 4) s = s.replace(/(蒙古族|藏族|回族|彝族|苗族|侗族|土家族|布依族|哈尼族|傣族|景颇族|傈僳族|白族|壮族|朝鲜族|哈萨克|柯尔克孜|羌族)+.*自治州$/, '');
  return s;
}
function shortProv(n) {
  return n.replace(/特别行政区$/, '').replace(/(维吾尔|壮族|回族)?自治区$/, '').replace(/[省市]$/, '');
}
function fmtPop(v) {
  if (!v) return '—';
  if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿';
  if (v >= 1e6) return Math.round(v / 1e4) + '万';
  if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return String(Math.round(v));
}
function fmtPts(v) {
  if (v == null) return '—';
  if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  if (v >= 100) return String(Math.round(v));
  if (v >= 10) return v.toFixed(0);
  return v.toFixed(1);
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function shade(hex, f) { // f > 0 变亮，f < 0 变暗
  const n = parseInt(hex.slice(1), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const t = f > 0 ? 255 : 0, a = Math.abs(f);
  r = Math.round(r + (t - r) * a); g = Math.round(g + (t - g) * a); b = Math.round(b + (t - b) * a);
  return `rgb(${r},${g},${b})`;
}

let APP, STORE, MAP, CIV;
const MUNI_PRI = new Set([110000, 120000, 310000, 500000, 810000, 820000, 710000]);
const CAPITALS = new Set([130100, 140100, 150100, 210100, 220100, 230100, 320100, 330100, 340100, 350100, 360100, 370100, 410100, 420100, 430100, 440100, 450100, 460100, 510100, 520100, 530100, 540100, 610100, 620100, 630100, 640100, 650100]);
const PRI = (C) => (MUNI_PRI.has(C.ad) ? 2 : CAPITALS.has(C.ad) ? 1 : 0);
let CITIES = []; // {ad, c, x, y, pop, name, d:[icon,col,label], capital, tab}
let BYAD = new Map();
let BOXES = []; // 当前帧：[{ad, x0,y0,x1,y1}]
let PROV_HITS = []; // 最近一次缓存重建：[{ad, wx, wy, cos, sin, hl, hh, a}]（世界坐标）
let hoverCity = null, hoverProv = null;
const SPRITES = new Map();
const MEAS = document.createElement('canvas').getContext('2d');

// ---------- 旗标精灵 ----------
const LAYOUT = {
  compact: { h: 18, name: 11, pop: 9.5, pad: 6 },
  full: { h: 22, name: 12.5, pop: 10.5, pad: 7 },
};
function bannerSprite(C, lay, tier, sel) {
  const dpr = MAP.dpr || 1;
  const capCol = C.pc || C.d[1];
  const key = `${C.ad}|${lay}|${tier ? 1 : 0}|${sel ? 1 : 0}|${dpr}|${capCol}`;
  let s = SPRITES.get(key); if (s) return s;
  const L = LAYOUT[lay], H = L.h;
  const name = (C.capital ? '★ ' : '') + C.name;
  MEAS.font = `700 ${L.name}px ${SERIF}`; const nameW = Math.ceil(MEAS.measureText(name).width);
  MEAS.font = `700 ${L.pop}px ${SANS}`; const popTxt = (C.c.pop?.confidence === 'low' ? '≈' : '') + fmtPop(C.pop); /* 估算人口（pop2025Est）加「≈」 */ const popW = Math.ceil(MEAS.measureText(popTxt).width);
  const capW = popW + 12 + 5; // 含箭头
  const medR = H / 2 - 2;
  const plateW = capW + L.pad + nameW + L.pad + medR * 2 + 4;
  // 产出行
  let yW = 0, yItems = null; const YH = 17;
  if (tier) {
    MEAS.font = `600 10px ${SANS}`;
    yItems = YIELDS.filter(([k]) => noFaith(k)).map(([k, ic, col]) => { const t = fmtPts(C.c.yields?.[k]); return { ic, col, t, w: 13 + Math.ceil(MEAS.measureText(t).width) }; });
    yW = yItems.reduce((a, b) => a + b.w, 0) + (yItems.length - 1) * 9 + 14;
  }
  const tabTxt = tier && C.tab ? C.tab : '';
  MEAS.font = `700 8px ${SERIF}`; const tabW = tabTxt ? Math.ceil(MEAS.measureText(tabTxt).width) + 14 : 0;
  const TABH = tabTxt ? 12 : 0;
  const W = Math.max(plateW, yW, tabW) + 4;
  const Ht = TABH + H + (tier ? YH - 3 : 0) + 6;
  const cv = document.createElement('canvas'); cv.width = Math.ceil(W * dpr); cv.height = Math.ceil(Ht * dpr);
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const px = (W - plateW) / 2, py = TABH + 1;
  // 城市名片小旗（上）
  if (tabTxt) {
    const tx = W / 2 - tabW / 2;
    g.beginPath(); g.moveTo(tx, TABH + 3); g.lineTo(tx + 3, 1); g.lineTo(tx + tabW - 3, 1); g.lineTo(tx + tabW, TABH + 3); g.closePath();
    g.fillStyle = shade(C.d[1], -0.15); g.fill(); g.lineWidth = 0.8; g.strokeStyle = 'rgba(20,12,4,.7)'; g.stroke();
    g.font = `700 8px ${SERIF}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff8e6'; g.fillText(tabTxt, W / 2, 1 + TABH / 2 + 0.5);
  }
  // 产出行（在旗标下方，略窄，先画以便被旗标压住上沿）
  if (tier) {
    const yx = (W - yW) / 2, yy = py + H - 3;
    rr(g, yx, yy, yW, YH, 4);
    const yg = g.createLinearGradient(0, yy, 0, yy + YH); yg.addColorStop(0, '#1c2634'); yg.addColorStop(1, '#0c1118');
    g.fillStyle = yg; g.fill(); g.lineWidth = 1; g.strokeStyle = 'rgba(201,164,92,.75)'; g.stroke();
    let x = yx + 7; const cy = yy + YH / 2 + 1.5;
    g.textBaseline = 'middle';
    yItems.forEach((it, j) => {
      if (j) { // 金色小菱形分隔
        const dx = x - 4.5; g.beginPath(); g.moveTo(dx, cy - 2.2); g.lineTo(dx + 2, cy); g.lineTo(dx, cy + 2.2); g.lineTo(dx - 2, cy); g.closePath(); g.fillStyle = 'rgba(201,164,92,.6)'; g.fill();
      }
      g.font = `9.5px ${EMOJI}`; g.textAlign = 'left'; g.fillStyle = it.col; g.fillText(it.ic, x, cy);
      g.font = `600 10px ${SANS}`; g.fillStyle = '#ece2c8'; g.fillText(it.t, x + 12.5, cy + 0.5);
      x += it.w + 9;
    });
  }
  // 牌面框（金属斜面）
  const frame = sel ? ['#fff4c4', '#e6bd55', '#8d6418'] : ['#ecd08a', '#a8833f', '#4f3a1b'];
  rr(g, px, py, plateW, H, H / 2);
  const fg = g.createLinearGradient(0, py, 0, py + H); fg.addColorStop(0, frame[0]); fg.addColorStop(0.5, frame[1]); fg.addColorStop(1, frame[2]);
  g.fillStyle = fg; g.fill();
  if (sel) { g.save(); g.shadowColor = 'rgba(255,214,110,.8)'; g.shadowBlur = 6; g.strokeStyle = 'rgba(255,230,150,.9)'; g.lineWidth = 1; g.stroke(); g.restore(); }
  const ix = px + 1.5, iy = py + 1.5, iw = plateW - 3, ih = H - 3;
  rr(g, ix, iy, iw, ih, ih / 2);
  const face = g.createLinearGradient(0, iy, 0, iy + ih); face.addColorStop(0, '#2b3849'); face.addColorStop(0.55, '#18212d'); face.addColorStop(1, '#0e141b');
  g.fillStyle = face; g.fill();
  // 左侧人口胶囊（省份「玩家颜色」，同原作的州色；无省色时用主导城区颜色），右缘箭头指向市名
  g.save(); rr(g, ix, iy, iw, ih, ih / 2); g.clip();
  const cx1 = ix + capW - 5, tip = ix + capW;
  g.beginPath(); g.moveTo(ix - 1, iy - 1); g.lineTo(cx1, iy - 1); g.lineTo(tip, iy + ih / 2); g.lineTo(cx1, iy + ih + 1); g.lineTo(ix - 1, iy + ih + 1); g.closePath();
  const cg = g.createLinearGradient(0, iy, 0, iy + ih); cg.addColorStop(0, shade(capCol, 0.18)); cg.addColorStop(1, shade(capCol, -0.28));
  g.fillStyle = cg; g.fill();
  // 上半高光
  g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(ix, iy, capW - 4, ih * 0.45);
  // 箭头缝：暗缝 + 亮唇
  g.beginPath(); g.moveTo(cx1, iy - 1); g.lineTo(tip, iy + ih / 2); g.lineTo(cx1, iy + ih + 1);
  g.lineWidth = 1.6; g.strokeStyle = 'rgba(8,6,4,.75)'; g.stroke();
  g.beginPath(); g.moveTo(cx1 + 1.4, iy - 1); g.lineTo(tip + 1.4, iy + ih / 2); g.lineTo(cx1 + 1.4, iy + ih + 1);
  g.lineWidth = 0.7; g.strokeStyle = 'rgba(236,208,138,.55)'; g.stroke();
  g.restore();
  g.font = `700 ${L.pop}px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 2; g.strokeStyle = 'rgba(0,0,0,.35)'; g.strokeText(popTxt, ix + (capW - 5) / 2 + 0.5, iy + ih / 2 + 0.5);
  g.fillStyle = '#fff'; g.fillText(popTxt, ix + (capW - 5) / 2 + 0.5, iy + ih / 2 + 0.5);
  // 市名
  const nx = ix + capW + L.pad;
  g.font = `700 ${L.name}px ${SERIF}`; g.textAlign = 'left';
  g.fillStyle = 'rgba(0,0,0,.55)'; g.fillText(name, nx + 0.6, iy + ih / 2 + 1.4);
  g.fillStyle = sel ? '#fff1c2' : '#efe4c6'; g.fillText(name, nx, iy + ih / 2 + 0.8);
  if (C.capital) { g.fillStyle = '#ecd08e'; g.fillText('★', nx, iy + ih / 2 + 0.8); }
  // 右侧城区圆章
  const mx = ix + iw - medR - 1, my = iy + ih / 2;
  g.beginPath(); g.arc(mx, my, medR, 0, TAU);
  const mg = g.createRadialGradient(mx - medR * 0.35, my - medR * 0.4, 0.5, mx, my, medR); mg.addColorStop(0, shade(C.d[1], 0.3)); mg.addColorStop(1, shade(C.d[1], -0.3));
  g.fillStyle = mg; g.fill(); g.lineWidth = 1; g.strokeStyle = 'rgba(236,208,138,.85)'; g.stroke();
  g.font = `${Math.round(medR * 1.25)}px ${EMOJI}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
  g.fillText(C.d[0], mx, my + 0.8);
  // 底部指针的起点（旗标下沿中点 / 产出行下沿中点）
  const ay = tier ? py + H - 3 + YH : py + H;
  s = { cv, W, H: Ht, ay, plateTop: py, plateW };
  SPRITES.set(key, s);
  return s;
}

// ---------- 旗标布局（每帧） ----------
function popFloor(R) { return R < 1.5 ? 15e6 : R < 2.2 ? 7e6 : R < 3 ? 4.5e6 : R < 4.5 ? 5e6 : R < 6 ? 3.5e6 : R < 8 ? 2.5e6 : R < 11 ? 1.5e6 : R < 16 ? 6e5 : 0; }
function selectedAd() {
  if (APP.selectedCity != null) return APP.selectedCity;
  if (APP.state.cityView != null) return APP.state.cityView;
  const i = MAP.selected; return i >= 0 ? CIV.hex.cityHex?.[i] ?? null : null;
}
function drawBanners(ctx, map) {
  if (APP.banners?.blind) { BOXES = []; return; }
  const R = map.s * map.k, W = map.W, H = map.H;
  const lay = R < 4 ? 'compact' : 'full';
  const floor = popFloor(R);
  const budget = clamp(Math.round((W * H) / 13000), 8, 140);
  const sel = selectedAd(), hov = hoverCity;
  const cvOpen = APP.state.cityView != null;
  const order = [];
  if (sel != null && BYAD.has(sel)) order.push(BYAD.get(sel));
  if (hov != null && hov !== sel && BYAD.has(hov)) order.push(BYAD.get(hov));
  for (const C of CITIES) if (C.ad !== sel && C.ad !== hov) order.push(C);
  // 城市视图打开时，cityview 自己画放大的旗标：这里跳过该城（只占位，避免别的旗标压上去）
  const cvAd = APP.state.cityView;
  const pvAd = APP.provView?.current ?? null;
  const placed = []; BOXES = [];
  const yieldBudget = R > 12 ? clamp(Math.round((W * H) / 250000), 3, 7) : 0;
  let nTier = 0;
  const lift = clamp(R * 0.35, 2, 16); // 指针尖离城市中心的高度（让出城市地块）
  const k = map.k, ox = map.ox, oy = map.oy;
  const hits = (b) => { for (const o of placed) if (!(b[2] + 5 < o[0] || b[0] - 5 > o[2] || b[3] + 4 < o[1] || b[1] - 4 > o[3])) return true; return false; };
  const draws = [];
  for (const C of order) {
    if (placed.length >= budget) break;
    const special = C.ad === sel || C.ad === hov;
    const pri = PRI(C) > 0; // 直辖市、港澳台、省会：不受人口门槛限制，放不下时尝试备选位置
    if (!special && !pri && C.pop < (pvAd != null && C.c.prov === pvAd ? floor * 0.25 : R < 4 ? floor * 1.5 : floor)) continue; // 省视图打开时本省门槛放低；全国尺度普通城市门槛提高
    const sx = (C.x - ox) * k, sy = (C.y - oy) * k;
    if (sx < -40 || sy < -10 || sx > W + 40 || sy > H + 60) continue;
    const isSel = C.ad === sel;
    const wantTier = lay === 'full' && R > 12 && (special || nTier < yieldBudget);
    let res = null;
    for (const tier of wantTier ? [true, false] : [false]) {
      const s = bannerSprite(C, lay, tier, isSel);
      // 备选位置：原位 → 右移 / 左移（指针仍能指到城市）→ 上移一层
      const d = Math.max(0, s.plateW / 2 - 16), up = s.ay + 4;
      const down = 2 * lift + 8 + s.ay; // 放到城市下方（指针朝上）
      const offs = pri ? [[0, 0], [d, 0], [-d, 0], [0, -up], [d, -up], [-d, -up], [0, down], [d, down], [-d, down]] : [[0, 0]];
      for (const [dx, dy] of offs) {
        let x0 = sx - s.W / 2 + dx, y0 = sy - lift - 4 - s.ay + dy;
        // 留在屏幕内 8 px（旗标滑进来，指针仍指向城市）
        x0 = clamp(x0, 8, Math.max(8, W - 8 - s.W)); y0 = clamp(y0, 8, Math.max(8, H - 8 - s.H));
        const b = [x0 + (s.W - s.plateW) / 2, y0, x0 + (s.W + s.plateW) / 2, y0 + s.ay];
        if (!special && hits(b)) continue;
        res = { s, x0, y0, b, tier, below: dy > 0 }; break;
      }
      if (res) break;
    }
    if (!res) continue;
    if (cvAd != null && C.ad === cvAd) { placed.push(res.b); BOXES.push({ ad: C.ad, x0: res.b[0], y0: res.b[1], x1: res.b[2], y1: res.b[3] }); continue; }
    if (res.tier && !special) nTier++;
    placed.push(res.b);
    BOXES.push({ ad: C.ad, x0: res.b[0], y0: res.b[1], x1: res.b[2], y1: res.b[3] });
    draws.push([C, res, sx, sy, isSel]);
  }
  // 从后往前画：优先级高的（选中 / 大城市）压在上面
  for (let j = draws.length - 1; j >= 0; j--) {
    const [C, { s, x0, y0, below }, sx, sy, isSel] = draws[j];
    ctx.globalAlpha = cvOpen && !isSel ? 0.35 : 1;
    // 城市点（没有城市地块模块时）
    if (!APP.tiles) {
      ctx.beginPath(); ctx.arc(sx, sy, R < 4 ? 2.2 : 3, 0, TAU); ctx.fillStyle = '#f3ead2'; ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = C.d[1]; ctx.stroke();
    }
    // 指针
    const bx = clamp(sx, x0 + s.W / 2 - s.plateW / 2 + 10, x0 + s.W / 2 + s.plateW / 2 - 10), by = below ? y0 + 0.5 : y0 + s.ay - 0.5;
    const tipY = below ? Math.min(by - 3, Math.max(sy + lift, by - 40)) : Math.max(by + 3, Math.min(sy - lift, by + 40));
    ctx.beginPath(); ctx.moveTo(bx - 4, by); ctx.lineTo(bx + 4, by); ctx.lineTo(clamp(sx, bx - 14, bx + 14), tipY); ctx.closePath();
    ctx.fillStyle = isSel ? '#e6bd55' : '#a8833f'; ctx.fill(); ctx.lineWidth = 0.8; ctx.strokeStyle = 'rgba(30,20,6,.8)'; ctx.stroke();
    ctx.drawImage(s.cv, x0, y0, s.W, s.H);
  }
  ctx.globalAlpha = 1;
}

// ---------- 省名 ----------
let PROVS = [];
function buildProvLabels() {
  const g = STORE.grid, nb = MAP.nb, N = g.count;
  const provOf = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) { const ci = g.county[i]; if (ci >= 0) provOf[i] = STORE.counties[ci].prov; }
  const SQ3 = Math.sqrt(3), s = MAP.s;
  // 数值下标查表（原来每次拼字符串查 Map，启动时要 1 秒多）；返回该点所在格的省 adcode（不在网格上为 -1）
  let q0 = Infinity, q1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  for (let i = 0; i < N; i++) { const q = g.q[i], r = g.r[i]; if (q < q0) q0 = q; if (q > q1) q1 = q; if (r < r0) r0 = r; if (r > r1) r1 = r; }
  const QW = q1 - q0 + 1, RH = r1 - r0 + 1, PIDX = new Int32Array(QW * RH).fill(-1);
  for (let i = 0; i < N; i++) PIDX[(g.r[i] - r0) * QW + (g.q[i] - q0)] = provOf[i];
  const provAtW = (x, y) => {
    const qf = (SQ3 / 3 * x - y / 3) / s, rf = (2 / 3 * y) / s;
    let xc = qf, zc = rf, yc = -xc - zc, rx = Math.round(xc), ry = Math.round(yc), rz = Math.round(zc);
    const dx = Math.abs(rx - xc), dy = Math.abs(ry - yc), dz = Math.abs(rz - zc);
    if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry;
    const qi = rx - q0, ri = rz - r0; if (qi < 0 || qi >= QW || ri < 0 || ri >= RH) return -1;
    return PIDX[ri * QW + qi];
  };
  const out = [];
  for (const [ad, list] of STORE.hexesOfProv) {
    const pinfo = g.provinces[ad]; if (!pinfo || list.length < 1) continue;
    const text = shortProv(pinfo.name);
    // 距省界的格数（多源 BFS）
    const dist = new Map(); let q = [];
    for (const i of list) { let edge = false; for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j < 0 || provOf[j] !== ad) { edge = true; break; } } if (edge) { dist.set(i, 0); q.push(i); } }
    while (q.length) { const nq = []; for (const i of q) for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j >= 0 && provOf[j] === ad && !dist.has(j)) { dist.set(j, dist.get(i) + 1); nq.push(j); } } q = nq; }
    // 主成分轴
    let mx = 0, my = 0; for (const i of list) { mx += MAP.cx[i]; my += MAP.cy[i]; } mx /= list.length; my /= list.length;
    let sxx = 0, syy = 0, sxy = 0; for (const i of list) { const dx = MAP.cx[i] - mx, dy = MAP.cy[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const phi = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = Math.max(1, tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det)));
    const elong = Math.sqrt(l1 / l2);
    // 方向：近圆形 → 水平；竖长 → 竖排；其它 → 沿轴旋转（限 ±35°）
    let vertical = false, rot = 0;
    if (elong >= 1.3) {
      const deg = (phi * 180) / Math.PI;
      if (Math.abs(deg) <= 50) rot = clamp(deg, -35, 35) * Math.PI / 180;
      else { vertical = text.length > 1; const d2 = deg > 0 ? deg - 90 : deg + 90; rot = clamp(d2, -25, 25) * Math.PI / 180; if (!vertical) rot = 0; }
    }
    // 候选锚点：离省界最远的几格
    const cands = [...dist.entries()].sort((a, b) => b[1] - a[1] || 0).slice(0, 6).map(([i]) => i);
    const n = text.length, sp = 0.5;
    const fits = (cx, cy, size) => {
      const len = n * size + (n - 1) * size * sp, thick = size;
      const ux = vertical ? -Math.sin(rot) : Math.cos(rot), uy = vertical ? Math.cos(rot) : Math.sin(rot); // 文字走向
      const vx = -uy, vy = ux;
      const steps = Math.max(3, Math.ceil(len / (s * 0.9))); let miss = 0, tot = 0;
      for (let a = 0; a <= steps; a++) for (const b of [-0.5, 0, 0.5]) {
        const t = (a / steps - 0.5) * len, w = b * thick;
        tot++; if (provAtW(cx + ux * t + vx * w, cy + uy * t + vy * w) !== ad) miss++;
      }
      return miss <= tot * 0.04;
    };
    let best = null;
    const span = Math.sqrt(l1) * 4;
    for (const i of cands) {
      // 二分找最大可放下的字号（原为每次 ×0.9 递减）
      let hi = span / Math.max(1, n * (1 + sp)), lo = s * 0.5, size = 0;
      if (hi > lo && fits(MAP.cx[i], MAP.cy[i], hi)) size = hi;
      else if (hi > lo && fits(MAP.cx[i], MAP.cy[i], lo)) { for (let it = 0; it < 9; it++) { const m = (lo + hi) / 2; if (fits(MAP.cx[i], MAP.cy[i], m)) lo = m; else hi = m; } size = lo; }
      if (best && size <= best.size) continue;
      if (!best || size > best.size) best = { i, size };
    }
    out.push({ ad, text, hi: best.i, x: MAP.cx[best.i], y: MAP.cy[best.i], size: best.size, rot, vertical, n: list.length, isMuni: [110000, 120000, 310000, 500000, 810000, 820000].includes(ad) });
  }
  out.sort((a, b) => b.size - a.size || b.n - a.n);
  return out;
}
// 两个旋转矩形是否相交（分离轴定理）
function obbHit(A, B) {
  const dx = B.x - A.x, dy = B.y - A.y;
  for (const [ax, ay] of [[A.ux, A.uy], [-A.uy, A.ux], [B.ux, B.uy], [-B.uy, B.ux]]) {
    const pa = A.hl * Math.abs(A.ux * ax + A.uy * ay) + A.hh * Math.abs(-A.uy * ax + A.ux * ay);
    const pb = B.hl * Math.abs(B.ux * ax + B.uy * ay) + B.hh * Math.abs(-B.uy * ax + B.ux * ay);
    if (Math.abs(dx * ax + dy * ay) > pa + pb) return false;
  }
  return true;
}
// 省名精灵：每个（省, 量化字号, 粗细, dpr, 主题）栅格化一次，之后只贴图（原来每次重建缓存都逐字描边，缩放时很慢）
const PROV_SPR = new Map();
function provSprite(P, px, small, n, len, sp, ux, uy, hw, hh, dpr) {
  const th = APP?.tiles?.theme || 'day';
  const key = P.ad + '|' + px.toFixed(2) + '|' + (small ? 1 : 0) + '|' + dpr + '|' + th;
  let o = PROV_SPR.get(key); if (o) return o;
  if (PROV_SPR.size > 400) PROV_SPR.clear();
  const w = Math.ceil(2 * hw + px * 0.6 + 6), h = Math.ceil(2 * hh + px * 0.6 + 6);
  const cv = document.createElement('canvas'); cv.width = Math.ceil(w * dpr); cv.height = Math.ceil(h * dpr);
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  g.font = `${small ? 700 : 600} ${px.toFixed(1)}px ${SERIF}`;
  g.lineWidth = small ? 1.8 : Math.max(1.2, Math.min(2.6, px * 0.03));
  if (th === 'parchment') {
    g.strokeStyle = 'rgba(246,238,218,0.82)';
    g.fillStyle = `rgba(52,34,18,${small ? 0.92 : 0.78})`;
  } else if (th === 'night') {
    g.strokeStyle = 'rgba(4,10,18,0.82)';
    g.fillStyle = `rgba(240,218,162,${small ? 0.88 : 0.62})`;
  } else {
    g.strokeStyle = 'rgba(25,18,10,0.48)';
    g.fillStyle = `rgba(255,246,222,${small ? 0.92 : 0.74})`;
  }
  for (let j = 0; j < n; j++) {
    const t = -len / 2 + px / 2 + j * (px + sp);
    g.save(); g.translate(w / 2 + ux * t, h / 2 + uy * t); g.rotate(P.rot);
    g.strokeText(P.text[j], 0, 0); g.fillText(P.text[j], 0, 0); g.restore();
  }
  o = { cv, w, h }; PROV_SPR.set(key, o); return o;
}
function drawProvLabels(ctx, map) {
  PROV_HITS = [];
  if (APP.banners?.blind) return;
  const R = map.s * map.k;
  const fade = 1 - smooth(8, 13, R);
  if (fade <= 0.01) return;
  const k = map.k, ox = map.ox, oy = map.oy;
  const boxes = [];
  ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  for (const P of PROVS) {
    let px = P.size * k, small = false;
    if (P.isMuni && px < 20) continue; // 直辖市 / 港澳：城市旗标上已有名字
    if (px < 10) { // 小省份：粗体小字（上限 15 px），允许溢出省界
      small = true; px = clamp(px * 1.6, 10, 15);
    }
    px = Math.min(px, 110);
    px = 2 ** (Math.round(Math.log2(px) * 6) / 6); // 量化字号（约 12% 一档）：缩放时可复用已栅格化的省名精灵
    const hl = map.highlight; // 省视图 / 城市视图 / 图例筛选压暗时，范围外的省名一起淡下去
    const a = fade * (small ? 0.85 : smooth(8, 13, px)) * (hl && hl.size && !hl.has(P.hi) ? 0.3 : 1);
    if (a <= 0.02) continue;
    const sp = px * 0.5, n = P.text.length, len = n * px + (n - 1) * sp;
    const sx = (P.x - ox) * k, sy = (P.y - oy) * k;
    const ux = P.vertical ? -Math.sin(P.rot) : Math.cos(P.rot), uy = P.vertical ? Math.cos(P.rot) : Math.sin(P.rot);
    const hw = Math.abs(ux) * len / 2 + Math.abs(uy) * px / 2, hh = Math.abs(uy) * len / 2 + Math.abs(ux) * px / 2;
    const b = [sx - hw, sy - hh, sx + hw, sy + hh];
    if (b[2] < 0 || b[0] > map.W || b[3] < 0 || b[1] > map.H) continue;
    const ob = { x: sx, y: sy, ux, uy, hl: len / 2 + 2, hh: px / 2 + 2, b };
    if (boxes.some((o) => !(b[2] < o.b[0] || b[0] > o.b[2] || b[3] < o.b[1] || b[1] > o.b[3]) && obbHit(ob, o))) continue;
    boxes.push(ob);
    const spr = provSprite(P, px, small, n, len, sp, ux, uy, hw, hh, map.dpr || 1);
    ctx.globalAlpha = a; ctx.drawImage(spr.cv, sx - spr.w / 2, sy - spr.h / 2, spr.w, spr.h); ctx.globalAlpha = 1;
    // 命中区（世界坐标），供点击省名
    PROV_HITS.push({ ad: P.ad, wx: P.x, wy: P.y, ux, uy, hl: len / 2 / k, hh: px / 2 / k, a });
  }
  ctx.restore();
}

// ---------- 命中测试 ----------
function hitTest(px, py) {
  for (let j = 0; j < BOXES.length; j++) { const b = BOXES[j]; if (px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1) return { kind: 'city', ad: b.ad }; }
  if (PROV_HITS.length) {
    const [wx, wy] = MAP.s2w(px, py);
    for (const h of PROV_HITS) {
      if (h.a < 0.3) continue;
      const dx = wx - h.wx, dy = wy - h.wy;
      const t = dx * h.ux + dy * h.uy, w = -dx * h.uy + dy * h.ux;
      if (Math.abs(t) <= h.hl && Math.abs(w) <= h.hh * 1.1) return { kind: 'province', ad: h.ad };
    }
  }
  return null;
}
function openCity(ad) {
  if (APP.openCity) return APP.openCity(ad);
  return APP.focusPlace({ kind: 'city', ad });
}
function openProvince(ad) {
  if (APP.openProvince) return APP.openProvince(ad);
  return APP.focusPlace({ kind: 'province', ad });
}
function cityTip(C, e) {
  const tt = document.getElementById('tooltip'); if (!tt) return;
  if (!e || e.pointerType === 'touch') { tt.classList.add('hidden'); return; }
  const p = C.c.pop || {}, d = C.dd;
  tt.innerHTML = `<div class="t">${esc(C.c.name)}${C.capital ? ' <small>首都</small>' : ''}</div><div class="m">${esc(C.c.provName || '')}${C.c.tierName ? ' · ' + esc(C.c.tierName) : ''}</div>`
    + `<div class="bn-tip">全市常住人口 ${esc(fmtPop(p.value))}${p.year ? `（${p.year} 年末）` : ''}${p.est ? ' <span class="bn-low" title="' + esc(p.src || '') + '">估算</span>' : ''}${p.scope ? '<br><small>' + esc(p.scope) + '</small>' : ''}</div>`
    + (d ? `<div class="bn-tip">主导城区：${esc(DISTRICT[d.type]?.[0] || '')} ${esc(d.label)} · ${d.level} 级</div>` : '<div class="bn-tip muted">暂无城区数据</div>')
    + (C.c.specialty?.title ? `<div class="bn-tip">名片：「${esc(C.c.specialty.title)}」${C.c.specialty.derived ? '<small class="muted">（规则推导）</small>' : ''}</div>` : '')
    + '<div class="bn-tip muted">点击打开城市视图</div>';
  tt.classList.remove('hidden');
  const r = document.getElementById('stage')?.getBoundingClientRect() || { left: 0, top: 0, width: innerWidth, height: innerHeight };
  const tw = tt.offsetWidth || 240, th = tt.offsetHeight || 100;
  let x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
  if (x + tw > r.width - 4) x = Math.max(4, e.clientX - r.left - tw - 10);
  if (y + th > r.height - 4) y = Math.max(4, e.clientY - r.top - th - 10);
  tt.style.left = x + 'px'; tt.style.top = y + 'px';
}

// ---------- 安装 ----------
export async function install(app) {
  APP = app; STORE = app.store; MAP = app.map;
  if (!document.getElementById('css-banners')) { const l = document.createElement('link'); l.id = 'css-banners'; l.rel = 'stylesheet'; l.href = 'css/banners.css'; document.head.appendChild(l); }
  // 字体：自托管 Noto Serif SC 子集（style.css 的 @font-face），不再请求 fonts.googleapis.com
  CIV = await STORE.layer('civ'); if (!CIV) { console.warn('banners: 没有 civ 图层'); return; }
  const { project } = await import('./proj.js');
  CITIES = [];
  for (const c of CIV.cities) {
    if (c.lon == null || c.lat == null) continue;
    const [x, y] = project(c.lon, c.lat);
    const dd = dominantDistrict(c);
    const d = dd ? DISTRICT[dd.type] : NO_DISTRICT;
    const sp = c.specialty?.title;
    // 地图上的小旗只用有出处的名片（维基别称 / 国家先进制造业集群）；规则推导的名片只在悬停提示与城市视图里出现
    const tab = sp && !c.specialty.derived && sp !== '综合型城市' && sp.length <= 8 ? sp : dd ? TAB[dd.type] || '' : '';
    let pc = null; try { pc = app.provColor?.(c.prov) || app.tiles?.provColor?.(c.prov) || null; } catch { /* 无省色 */ }
    CITIES.push({ ad: c.adcode, c, x, y, pop: c.pop?.value || 0, name: shortCity(c.name), d, dd, pc, capital: c.adcode === 110000, tab });
  }
  // 避让优先级：直辖市、港澳台 > 省会 / 首府 > 其余按人口（首页优先保留天津、西安、南京等，而不是人口更多的普通地级市）
  CITIES.sort((a, b) => PRI(b) - PRI(a) || b.pop - a.pop);
  BYAD = new Map(CITIES.map((C) => [C.ad, C]));
  PROVS = buildProvLabels();

  MAP.staticOverlays.push(
    { cache: true, mod: 'banners', draw: drawProvLabels },
    { mod: 'banners', draw: drawBanners },
  );

  // 点击 / 悬停：旗标、省名优先于格子
  const origClick = MAP.onClick, origHover = MAP.onHover;
  MAP.onClick = (i, e) => {
    const h = e ? hitTest(e.offsetX, e.offsetY) : null;
    if (h?.kind === 'city') { MAP.selected = BYAD.get(h.ad)?.c.hex ?? MAP.selected; MAP.requestFrame(); openCity(h.ad); return; }
    if (h?.kind === 'province') { openProvince(h.ad); return; }
    origClick && origClick(i, e);
  };
  MAP.onHover = (i, e) => {
    const h = e ? hitTest(e.offsetX, e.offsetY) : null;
    const hc = h?.kind === 'city' ? h.ad : i >= 0 ? CIV.hex.cityHex?.[i] ?? null : null;
    const hp = h?.kind === 'province' ? h.ad : null;
    MAP.cv.style.cursor = h ? 'pointer' : '';
    if (hc !== hoverCity || hp !== hoverProv) { hoverCity = hc; hoverProv = hp; MAP.requestFrame(); }
    if (h?.kind === 'city') { if (MAP.hover !== -1) { MAP.hover = -1; MAP.requestFrame(); } cityTip(BYAD.get(h.ad), e); return; }
    origHover && origHover(i, e);
  };

  // 字体到位后重画（Google Fonts 按字形分片下载）
  if (document.fonts?.load) {
    const sample = CITIES.map((C) => C.name).join('') + PROVS.map((P) => P.text).join('') + '★';
    Promise.all([document.fonts.load(`700 13px "Noto Serif SC"`, sample), document.fonts.load(`600 40px "Noto Serif SC"`, sample)])
      .then(() => { SPRITES.clear(); PROV_SPR.clear(); MAP.redraw(); }).catch(() => {});
  }
  window.addEventListener('resize', () => SPRITES.size > 2000 && SPRITES.clear());

  let isBlind = false;
  app.banners = {
    get blind() { return isBlind; },
    setBlind(v) { v = !!v; if (isBlind === v) return; isBlind = v; MAP.redraw(); },
    redraw() { SPRITES.clear(); PROV_SPR.clear(); MAP.redraw(); },
    hitTest, boxes: () => BOXES.slice(), _provs: () => PROVS, provLabels: () => PROV_HITS.map((h) => ({ ad: h.ad, px: +(h.hh * 2 * MAP.k).toFixed(1), a: +h.a.toFixed(2) })), DISTRICT, dominantDistrict,
  };
  if (Array.isArray(app.tiles?.onThemeChange)) app.tiles.onThemeChange.push(() => { PROV_SPR.clear(); SPRITES.clear(); });
  MAP.redraw();
}
