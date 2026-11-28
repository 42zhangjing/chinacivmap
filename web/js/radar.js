// 六维文明能力雷达图（纯 SVG，供城市视图与省视图复用）
// 刻度：将「相对全国均值的倍数（ratio）」映射到半径：
//   ratio = 1.0 → 半径 50%（虚线全国基准六边形）
//   采用平滑对数压缩：r = clamp(0.5 + 0.34 * log2(ratio), 0.10, 1.0)
//   这样 ×0.25 落在 ~16%，×1.0 落在 50%，×2.0 落在 84%，×2.8+ 触顶，高低差异一目了然又不会因单项极端值压扁其余五轴。

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function ratioToR(ratio) {
  if (ratio == null || !isFinite(ratio) || ratio <= 0) return 0.1;
  return clamp(0.5 + 0.32 * Math.log2(ratio), 0.1, 1);
}

/**
 * @param {Array<{label:string, icon:string, ratio:number|null, color:string, tip?:string}>} axes 固定 6 轴
 * @param {{accent?:string, title?:string, note?:string}} opts
 */
export function renderRadarSvg(axes, { accent = '#ecd08e', title = '文明六维能力画像', note = '虚线为全国人均基准（×1.0）' } = {}) {
  const N = axes.length;
  if (N < 3) return '';
  const cx = 148, cy = 104, R = 68;
  const pt = (i, r) => {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / N;
    return [cx + Math.cos(a) * R * r, cy + Math.sin(a) * R * r];
  };
  const poly = (rs) => rs.map((r, i) => pt(i, r).map((v) => v.toFixed(1)).join(',')).join(' ');
  const gridLevels = [0.25, 0.5, 0.75, 1.0];
  const vals = axes.map((a) => ratioToR(a.ratio));
  const dataPts = vals.map((r, i) => pt(i, r));

  // 格网
  const grids = gridLevels.map((lv) => {
    const pts = Array.from({ length: N }, (_, i) => pt(i, lv).map((v) => v.toFixed(1)).join(',')).join(' ');
    const isBase = lv === 0.5;
    return `<polygon points="${pts}" fill="none" stroke="${isBase ? 'rgba(236,208,142,0.52)' : 'rgba(201,164,92,0.16)'}" stroke-width="${isBase ? 1.2 : 0.8}"${isBase ? ' stroke-dasharray="3.5 3"' : ''}/>`;
  }).join('');

  // 辐射轴线
  const spokes = axes.map((_, i) => {
    const [x, y] = pt(i, 1);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(201,164,92,0.2)" stroke-width="0.8"/>`;
  }).join('');

  // 轴端标签
  const labels = axes.map((a, i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / N;
    const lx = cx + Math.cos(ang) * (R + 22);
    const ly = cy + Math.sin(ang) * (R + 18);
    const anchor = Math.abs(Math.cos(ang)) < 0.25 ? 'middle' : Math.cos(ang) > 0 ? 'start' : 'end';
    const rTxt = a.ratio != null && isFinite(a.ratio) ? `×${a.ratio >= 10 ? a.ratio.toFixed(0) : a.ratio.toFixed(1)}` : '—';
    return `<g class="rd-lbl" transform="translate(${lx.toFixed(1)},${ly.toFixed(1)})">
      <title>${esc(a.tip || `${a.label}：相对全国基准 ${rTxt}`)}</title>
      <text text-anchor="${anchor}" y="-2" fill="#efe4c6" font-size="11" font-weight="600">${a.icon} ${esc(a.label)}</text>
      <text text-anchor="${anchor}" y="11" fill="${a.color || '#ecd08e'}" font-size="10.5" font-weight="700">${rTxt}</text>
    </g>`;
  }).join('');

  // 顶点圆点
  const dots = dataPts.map(([x, y], i) => {
    const a = axes[i];
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="${a.color || accent}" stroke="#0e1620" stroke-width="1.4"><title>${esc(a.tip || a.label)}</title></circle>`;
  }).join('');

  const uid = 'rdg' + Math.random().toString(36).slice(2, 7);
  return `<div class="civ-radar">
    <div class="civ-radar-h"><span>${esc(title)}</span><small>${esc(note)}</small></div>
    <svg viewBox="0 0 296 208" class="civ-radar-svg" role="img" aria-label="${esc(title)}">
      <defs>
        <radialGradient id="${uid}" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="${accent}" stop-opacity="0.46"/>
          <stop offset="100%" stop-color="${accent}" stop-opacity="0.14"/>
        </radialGradient>
      </defs>
      ${grids}
      ${spokes}
      <polygon points="${poly(vals)}" fill="url(#${uid})" stroke="${accent}" stroke-width="1.8" stroke-linejoin="round"/>
      ${dots}
      ${labels}
    </svg>
  </div>`;
}
