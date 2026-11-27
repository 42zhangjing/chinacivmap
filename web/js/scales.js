// 配色与比例尺
export const PALETTES = {
  gold: ['#1a1408', '#3d2c0c', '#6b4a12', '#9c6c17', '#c98f22', '#e8b64c', '#f7dc8f', '#fff6d6'],
  viridis: ['#440154', '#46327e', '#365c8d', '#277f8e', '#1fa187', '#4ac16d', '#a0da39', '#fde725'],
  magma: ['#000004', '#221150', '#5f187f', '#982d80', '#d3436e', '#f8765c', '#febb81', '#fcfdbf'],
  blues: ['#0b1a2e', '#123456', '#1b4f7f', '#2a6aa5', '#4a8cc4', '#78b0dc', '#acd2ef', '#e2f1fb'],
  greens: ['#0c1a0e', '#123a19', '#1b5a25', '#2a7a33', '#47a047', '#78c26a', '#b2df98', '#e8f7d8'],
  reds: ['#1a0a08', '#45140e', '#731f15', '#a3301f', '#cf4b2d', '#ec7a4f', '#f7b08a', '#fde2cf'],
  purples: ['#140b22', '#2b1550', '#46207c', '#6533a3', '#8452c2', '#a77fd8', '#cbb0ea', '#efe4fa'],
  teal: ['#06181a', '#0b3337', '#0f4f55', '#156c73', '#228b91', '#45aaae', '#86cbc9', '#cdeeea'],
  diverge: ['#2b5fa8', '#5d8fc9', '#9bbde0', '#d9e6f2', '#f3dcc8', '#e8a27a', '#d2643f', '#a52a1a'],
  heat: ['#0d1b3a', '#1f4e8c', '#3a8fb7', '#8cc9a0', '#f2e27a', '#f5a443', '#e0592c', '#a3171c'],
  // 低端偏暗、适合作为点/线底图的配色
  dimgold: ['#11161d', '#1f2228', '#33302a', '#4d4330', '#6e5a33', '#957535', '#c09a42', '#ebc867'],
  dimblue: ['#0f1620', '#14202e', '#192c40', '#1f3a55', '#284b6c', '#365f86', '#4b78a3', '#6b98c2'],
  smog: ['#1d4a3a', '#3f7a3e', '#8aa63f', '#d2c048', '#e3963c', '#d0582f', '#a52a2a', '#6e1630'],
  earth: ['#2b2116', '#4b3720', '#6e5129', '#94713a', '#b5934f', '#cdb36f', '#e2d29b', '#f5edd0'],
};
export const CAT_COLORS = ['#e8b64c', '#5fb3d9', '#e0604c', '#7ec46a', '#b07cd8', '#f08fb0', '#4fc2b0', '#d9a066', '#8fa3ff', '#c4d65a', '#ff9f43', '#9aa8b8', '#5d8a4a', '#c06c84', '#6c8ebf', '#f6e58d'];

export function hexToRgb(h) { const n = parseInt(h.slice(1, 7), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
export function rgbToHex([r, g, b]) { return '#' + ((1 << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)).toString(16).slice(1); }
export function mix(a, b, t) { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]); }
export function interp(pal, t) {
  t = Math.max(0, Math.min(1, t));
  const x = t * (pal.length - 1), i = Math.min(pal.length - 2, Math.floor(x)), f = x - i;
  const a = hexToRgb(pal[i]), b = hexToRgb(pal[i + 1]);
  return rgbToHex([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
}
// 取 1–2 位有效数字的"好看"数
function nice(x) { return !isFinite(x) || x === 0 ? x : +x.toPrecision(2); }

// 量化成 32 级，减少填充批次。
// scale: 'auto' | 'linear' | 'log' | 'sqrt' | 'quantile'
// 对数比例尺：低端取正值的 lowQ 分位（默认 5%），且不超过 maxDecades 个数量级，避免极小值把图例拉长；
// 小于 lo 的值（含 0）都画成最暗一档。
export function makeScale(values, { scale = 'auto', palette = 'gold', domain = null, steps = 32, lowQ = 0.05, highQ = 0.98, maxDecades = 3.5 } = {}) {
  const pal = Array.isArray(palette) ? palette : PALETTES[palette] || PALETTES.gold;
  const v = []; for (const x of values) if (x != null && isFinite(x)) v.push(x);
  const sorted = Float64Array.from(v).sort();
  const n = sorted.length;
  const pick = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(p * arr.length)))];
  let lo = domain ? domain[0] : pick(sorted, 0.02), hi = domain ? domain[1] : pick(sorted, highQ);
  const pos = n && sorted[0] >= 0;
  let posArr = null;
  const positives = () => { if (!posArr) { let k = 0; while (k < n && sorted[k] <= 0) k++; posArr = sorted.subarray(k); } return posArr; };
  if (scale === 'auto') {
    const P = positives();
    scale = pos && hi > 0 && P.length > 10 && pick(P, 0.99) / Math.max(pick(P, 0.5), 1e-12) > 20 ? 'log' : 'linear';
  }
  let f;
  if (scale === 'log') {
    const P = positives();
    if (!domain) {
      hi = P.length ? pick(P, highQ) : 1;
      lo = P.length ? pick(P, lowQ) : hi / 10;
    }
    lo = Math.max(lo, hi / 10 ** maxDecades, 1e-12);
    if (!(hi > lo)) hi = lo * 10;
    const L0 = Math.log10(lo), L1 = Math.log10(hi);
    f = (x) => (x <= lo ? 0 : (Math.log10(x) - L0) / (L1 - L0));
  } else if (scale === 'sqrt') {
    if (lo < 0) lo = 0;
    const s0 = Math.sqrt(lo), s1 = Math.sqrt(Math.max(hi, lo + 1e-12));
    f = (x) => (Math.sqrt(Math.max(0, x)) - s0) / ((s1 - s0) || 1);
  } else if (scale === 'quantile') {
    f = (x) => { let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (sorted[m] < x) a = m + 1; else b = m; } return a / Math.max(1, n - 1); };
  } else {
    f = (x) => (x - lo) / ((hi - lo) || 1);
  }
  const colors = Array.from({ length: steps }, (_, k) => interp(pal, k / (steps - 1)));
  const color = (x) => (x == null || !isFinite(x) ? null : colors[Math.round(Math.max(0, Math.min(1, f(x))) * (steps - 1))]);
  // 刻度均匀分布在色带上（图例用 space-between 排列，所以刻度必须对应等分位置）
  const T = [0, 0.25, 0.5, 0.75, 1];
  let ticks;
  if (scale === 'log') { const L0 = Math.log10(lo), L1 = Math.log10(hi); ticks = T.map((t) => nice(10 ** (L0 + t * (L1 - L0)))); }
  else if (scale === 'sqrt') { const s0 = Math.sqrt(lo), s1 = Math.sqrt(hi); ticks = T.map((t) => nice((s0 + t * (s1 - s0)) ** 2)); }
  else if (scale === 'quantile') ticks = T.map((t) => nice(pick(sorted, t)));
  else ticks = T.map((t) => nice(lo + t * (hi - lo)));
  return { color, lo, hi, scale, pal, f, ticks, colors };
}

export function fmt(x, unit = '') {
  if (x == null || !isFinite(x)) return '—';
  const a = Math.abs(x);
  let s;
  if (a >= 1e8) s = (x / 1e8).toFixed(a >= 1e9 ? 1 : 2) + '亿';
  else if (a >= 1e4) s = (x / 1e4).toFixed(a >= 1e5 ? 0 : 1) + '万';
  else if (a >= 100) s = Math.round(x).toLocaleString('zh-CN');
  else if (a >= 1) s = x.toFixed(1).replace(/\.0$/, '');
  else if (a === 0) s = '0';
  else s = x.toPrecision(2);
  return unit ? s + ' ' + unit : s;
}
// 比例 → 百分数
export function pct(x, d = 1) { return x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d).replace(/\.0$/, '') + '%'; }
