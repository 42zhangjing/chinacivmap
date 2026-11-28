// 九位顾问（《文明》式顾问简报）。数据：data/layers/advisors.json（pipeline/85-advisors.mjs 从各图层现算）。
// 顶栏「顾问」按钮 → 左侧抽屉（手机上为底部抽屉）：顾问头像 + 该顾问的洞见卡片；
// 卡片上的按钮切换视角 / 飞到地点；涉及胡焕庸线的洞见会在地图上画出这条线。
import { project } from './proj.js';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND = { ranking: '排名', outlier: '异类', correlation: '相关', contrast: '对比', regional: '东西' };
const LS_KEY = 'chinaciv.advisors.current';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式 */ } };

let APP = null, DATA = null, EL = null, current = null, myHighlight = null;

export async function install(app) {
  APP = app;
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'css/advisors.css' + (app.assetVer || ''); document.head.appendChild(link);
  if (!app.store.has('advisors')) { console.warn('advisors: 图层 advisors 未打包（运行 node pipeline/85-advisors.mjs && node pipeline/90-bundle.mjs）'); return; }
  const btn = app.topButtons('顾问', '九位顾问的数据简报', () => toggle());
  btn.classList.add('adv-topbtn');
  btn.innerHTML = '<span class="adv-topicon" aria-hidden="true">♛</span><span class="adv-toplabel">顾问</span>';
  EL = document.createElement('aside');
  EL.id = 'advisors'; EL.className = 'hidden'; EL.setAttribute('aria-label', '顾问');
  document.getElementById('app').appendChild(EL);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !EL.classList.contains('hidden')) close(); });
  app.openAdvisors = (id) => open(id); // 供其他模块调用（可选）
}

async function load() {
  if (DATA) return DATA;
  const L = await APP.store.layer('advisors');
  DATA = { advisors: L.advisors || [], insights: L.insights || [], method: L.method || '', huLine: L.huLine };
  DATA.byAdvisor = new Map(DATA.advisors.map((a) => [a.id, DATA.insights.filter((x) => x.advisor === a.id)]));
  return DATA;
}
async function toggle() { if (EL.classList.contains('hidden')) await open(); else close(); }
function sync() { document.body.classList.toggle('adv-open', !EL.classList.contains('hidden') && !EL.classList.contains('min')); }
function setMin(v) { EL.classList.toggle('min', v); const b = EL.querySelector('.adv-min'); if (b) { b.textContent = v ? '▴' : '▾'; b.setAttribute('aria-label', v ? '展开' : '收起'); } sync(); }
async function open(id) {
  EL.classList.remove('hidden', 'min'); sync(); APP.claimDrawer?.('advisors', close);
  if (!DATA) { EL.innerHTML = '<div class="adv-loading">顾问们正在整理简报…</div>'; try { await load(); } catch (e) { EL.innerHTML = `<div class="adv-loading">载入失败：${esc(e.message)}</div>`; return; } }
  current = id || current || lsGet(LS_KEY) || DATA.advisors[0]?.id;
  if (!DATA.byAdvisor.has(current)) current = DATA.advisors[0]?.id;
  render();
}
function close() { EL.classList.add('hidden'); sync(); clearHighlight(); APP.releaseDrawer?.('advisors'); }

// ---------- 渲染 ----------
function portrait(a, size = '') {
  return `<span class="adv-portrait ${size}" style="--ac:${esc(a.color)}"><span class="adv-emoji" aria-hidden="true">${a.icon}</span></span>`;
}
function render() {
  const a = DATA.advisors.find((x) => x.id === current);
  const list = DATA.byAdvisor.get(current) || [];
  EL.innerHTML = `
    <div class="adv-head">
      <div class="adv-title">顾问团 <small>${DATA.insights.length} 条数据简报</small></div>
      <button class="adv-min" title="收起 / 展开" aria-label="收起">▾</button>
      <button class="adv-close" title="关闭" aria-label="关闭">×</button>
    </div>
    <div class="adv-council" role="tablist">
      ${DATA.advisors.map((x) => `<button class="adv-seat${x.id === current ? ' on' : ''}" data-id="${esc(x.id)}" role="tab" aria-selected="${x.id === current}" title="${esc(x.name)}">${portrait(x)}<span class="adv-seatname">${esc(x.name.replace('顾问', ''))}</span></button>`).join('')}
      ${(APP.councilExtras || []).map((x, k) => `<button class="adv-seat adv-extra" data-extra="${k}" title="${esc(x.title)}">${portrait({ color: '#8a6d34', icon: x.icon })}<span class="adv-seatname">${esc(x.label)}</span></button>`).join('')}
    </div>
    <div class="adv-body">
      <div class="adv-hero" style="--ac:${esc(a.color)}">
        ${portrait(a, 'lg')}
        <div><div class="adv-name">${esc(a.name)}</div><div class="adv-motto">「${esc(a.motto)}」</div><div class="adv-domain">主管：${esc(a.domain)} · ${list.length} 条简报</div></div>
      </div>
      ${list.map(card).join('')}
      <p class="adv-method">${esc(DATA.method)}</p>
    </div>`;
  EL.querySelector('.adv-close').onclick = close;
  EL.querySelector('.adv-min').onclick = () => setMin(!EL.classList.contains('min'));
  EL.querySelector('.adv-head').addEventListener('click', (e) => { if (e.target.closest('button')) return; if (EL.classList.contains('min')) setMin(false); });
  EL.querySelectorAll('.adv-extra').forEach((b) => b.onclick = (e) => { e.stopPropagation(); const x = APP.councilExtras[+b.dataset.extra]; close(); x?.onclick?.(); });
  EL.querySelectorAll('.adv-seat:not(.adv-extra)').forEach((b) => b.onclick = () => { current = b.dataset.id; lsSet(LS_KEY, current); render(); EL.querySelector('.adv-body').scrollTop = 0; });
  EL.querySelectorAll('[data-act]').forEach((b) => b.onclick = () => act(b.dataset.ins, b.dataset.act));
}
function card(x) {
  const lens = resolveLens(x.action);
  const place = x.action?.place;
  const pname = place ? placeName(place) : '';
  const btns = [];
  if (lens) btns.push(`<button class="adv-btn" data-act="lens" data-ins="${esc(x.id)}" title="${esc(lens.lens.desc || '')}">◈ 视角：${esc(lens.label)}</button>`);
  if (pname) btns.push(`<button class="adv-btn" data-act="place" data-ins="${esc(x.id)}">➤ 飞往${esc(pname)}</button>`);
  if (lens && pname) btns.push(`<button class="adv-btn gold" data-act="both" data-ins="${esc(x.id)}">两者都看</button>`);
  if (x.kind === 'regional' && !lens) btns.push(`<button class="adv-btn" data-act="hu" data-ins="${esc(x.id)}">显示胡焕庸线</button>`);
  const stat = x.stats && x.stats.r != null ? `<span class="adv-r" title="Pearson 相关系数 / 样本数">r = ${x.stats.r >= 0 ? '+' : '−'}${Math.abs(x.stats.r).toFixed(2)} · n = ${x.stats.n}</span>` : '';
  const evid = (x.evidence || []).map((e) => `<code title="${esc(`${e.layer}.${e.level}.${e.field}`)}">${esc(e.label)}</code>`).join(' ');
  return `<article class="adv-card k-${esc(x.kind)}">
    <div class="adv-card-top"><span class="adv-kind">${esc(KIND[x.kind] || x.kind)}</span>${stat}</div>
    <h4>${esc(x.title)}</h4>
    <p>${esc(x.text)}</p>
    ${btns.length ? `<div class="adv-actions">${btns.join('')}</div>` : ''}
    <details class="adv-ev"><summary>依据与口径</summary>
      ${x.resolution ? `<div class="adv-res">⚠ ${esc(x.resolution)}</div>` : ''}
      <div class="adv-fields">字段：${evid}</div>
      ${x.sources?.length ? `<div class="adv-src">来源：${esc(x.sources.join('、'))}</div>` : ''}
    </details>
  </article>`;
}

// ---------- 视角与地点 ----------
// 视角候选 'layer.field' 的解析顺序（运行时按 app.LENSES 现查，不写死 id）：
//  1. 精选视角：covers 含该字段，或 id 去掉分隔符后相同（civ:gold ↔ civ.gold）
//  2. 精选视角的子视角：lens.layers 含该图层且某个 sub.field === 字段（返回时带 sub）
//  3. 自动视角 auto:<layer>.<field>（civlenses 把它们收进「更多…」，available 变 false，用 moreAvailable 判断）
const okL = (l) => { try { return (l.moreAvailable || l.available).call(l); } catch { return false; } };
function resolveLens(action) {
  if (!action) return null;
  const fields = [action.lensField, ...(action.lensAlt || [])].filter(Boolean);
  const LS = APP.LENSES;
  for (const f of fields) {
    const [layer, field] = f.split('.');
    let L = LS.find((l) => !l.auto && okL(l) && ((l.covers || []).includes(f) || l.id.replace(':', '.') === f));
    if (L) return { lens: L, label: L.label };
    L = LS.find((l) => !l.auto && okL(l) && (l.layers || []).includes(layer) && (l.subs || []).some((x) => x.field === field));
    if (L) { const sub = L.subs.find((x) => x.field === field); return { lens: L, sub: sub.key, label: `${L.label} · ${sub.label}` }; }
  }
  for (const f of fields) { const L = LS.find((l) => l.id === `auto:${f}` && okL(l)); if (L) return { lens: L, label: L.label }; }
  if (action.lens) { const L = LS.find((l) => l.id === action.lens && okL(l)); if (L) return { lens: L, label: L.label }; }
  return null;
}
async function applyLens(r) { if (!r) return; if (r.sub) r.lens.sub = r.sub; await APP.setLens(r.lens); }
function placeName(p) {
  const s = APP.store;
  if (p.kind === 'county') { const c = s.countyByAd.get(+p.ad); return c && countyHexes(c).length ? c.name : ''; }
  if (p.kind === 'city') return s.hexesOfCity.get(+p.ad)?.length ? s.cityName(+p.ad) || s.provName(+p.ad) : '';
  if (p.kind === 'province') return s.hexesOfProv.get(+p.ad)?.length ? s.provName(+p.ad) : '';
  return '';
}
// 面积很小的市辖区可能没有「自己的」格（格按多数面积归县）：退而取所在城市中离县中心最近的格
function countyHexes(c) {
  const s = APP.store; const own = s.hexesOfCounty.get(c.adcode); if (own?.length) return own;
  const pool = s.hexesOfCity.get(c.city) || []; const m = APP.map; if (!pool.length || !m) return [];
  const [x, y] = project(c.lon, c.lat); let best = -1, bd = Infinity;
  for (const i of pool) { const d = (m.cx[i] - x) ** 2 + (m.cy[i] - y) ** 2; if (d < bd) { bd = d; best = i; } }
  return best >= 0 ? [best] : [];
}
function clearHighlight() {
  const m = APP.map; if (m && myHighlight && m.highlight === myHighlight) { m.highlight = null; m.redraw(); }
  myHighlight = null;
}
function huOverlay() {
  const h = DATA.huLine; if (!h) return null;
  return {
    cache: true, _advisorsHu: true,
    draw(ctx, map) {
      const [x0, y0] = map.lonlat2s(h.a[0], h.a[1]), [x1, y1] = map.lonlat2s(h.b[0], h.b[1]);
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(11,20,32,0.85)'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.strokeStyle = '#f5d27a'; ctx.lineWidth = 2.2; ctx.setLineDash([10, 6]); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]);
      const t = 0.62, mx = x0 + (x1 - x0) * t, my = y0 + (y1 - y0) * t;
      ctx.save(); ctx.translate(mx, my); ctx.rotate(Math.atan2(y1 - y0, x1 - x0));
      ctx.font = '600 13px "Noto Serif SC","Songti SC",serif'; ctx.textAlign = 'center';
      ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(11,20,32,0.9)'; ctx.strokeText('胡焕庸线（黑河—腾冲）', 0, -8);
      ctx.fillStyle = '#f5d27a'; ctx.fillText('胡焕庸线（黑河—腾冲）', 0, -8);
      ctx.restore();
    },
  };
}
function showHu() {
  const m = APP.map; const o = huOverlay(); if (!o) return;
  m.overlays = [...(m.overlays || []).filter((x) => !x._advisorsHu), o]; // 切换视角时自动清除
  m.redraw();
}
async function act(id, what) {
  const x = DATA.insights.find((i) => i.id === id); if (!x) return;
  const m = APP.map;
  clearHighlight();
  if (what === 'lens' || what === 'both') await applyLens(resolveLens(x.action));
  if (x.kind === 'regional' || what === 'hu') { showHu(); if (what !== 'place') m.home(); }
  if ((what === 'place' || what === 'both') && x.action.place) {
    const p = x.action.place;
    if (p.kind === 'province' || p.kind === 'city') { // 省、市：飞过去并高亮（市不自动弹城市视图，点击城市格即可打开）
      const list = (p.kind === 'city' ? APP.store.hexesOfCity : APP.store.hexesOfProv).get(+p.ad);
      if (list?.length) { m.flyToHexes(list); myHighlight = new Set(list); m.highlight = myHighlight; m.redraw(); }
    } else if (p.kind === 'county') {
      const c = APP.store.countyByAd.get(+p.ad);
      if (c && APP.store.hexesOfCounty.get(c.adcode)?.length) APP.focusPlace({ kind: 'county', ad: c.adcode });
      else if (c) { const list = countyHexes(c); if (list.length) { m.flyToHexes(list, 40); m.selected = list[0]; APP.showHexPanel(list[0]); } }
    }
  }
  // 手机上收起抽屉，让出地图
  if (window.matchMedia('(max-width: 720px)').matches) setMin(true);
  EL.querySelectorAll('.adv-card').forEach((c) => c.classList.remove('active'));
  EL.querySelector(`[data-ins="${CSS.escape(id)}"]`)?.closest('.adv-card')?.classList.add('active');
}
