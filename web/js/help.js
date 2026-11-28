// 百科（📖 Almanac：关于本图 / 产出 / 省份 / 地形 / 视角 / 资源 / 奇观 / 数据来源 / 方法 / 缺口）、「?」快捷键窗口、首次访问引导、键盘操作
// 数据：data/sources.json（pipeline/92-sources.mjs 生成）+ civ 图层（nation / provinces / resources / wonders / civ 规则）
import { noFaith } from './prefs.js';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS_KEY = 'chinaciv.help.introSeen.v1';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式等 */ } };

let APP = null;
let SRC = null;           // sources.json（懒加载）
let NATION = null;        // civ.nation
const srcPromise = () => (SRC ? Promise.resolve(SRC) : fetch('data/sources.json').then((r) => { if (!r.ok) throw new Error('sources.json ' + r.status); return r.json(); }).then((j) => (SRC = j)));

function num(x) {
  if (x == null || !isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1e8) return (x / 1e8).toFixed(2) + ' 亿';
  if (a >= 1e4) return (x / 1e4).toFixed(a >= 1e5 ? 1 : 2) + ' 万';
  return Math.round(x).toLocaleString('zh-CN');
}

// ---------- 图标（16×16 内联 SVG） ----------
const ICONS = {
  food: '<path d="M8 15V6" stroke="currentColor" stroke-width="1.4"/><ellipse cx="6" cy="5" rx="1.6" ry="2.6" transform="rotate(-25 6 5)"/><ellipse cx="10" cy="5" rx="1.6" ry="2.6" transform="rotate(25 10 5)"/><ellipse cx="5.6" cy="9.4" rx="1.6" ry="2.6" transform="rotate(-35 5.6 9.4)"/><ellipse cx="10.4" cy="9.4" rx="1.6" ry="2.6" transform="rotate(35 10.4 9.4)"/><ellipse cx="8" cy="2.4" rx="1.3" ry="2.1"/>',
  production: '<rect x="2" y="2.5" width="9" height="4.5" rx="1" transform="rotate(-30 6.5 4.75)"/><rect x="7.4" y="5" width="2.2" height="10" rx="1" transform="rotate(-30 8.5 10)"/>',
  gold: '<circle cx="8" cy="8" r="6.5"/><circle cx="8" cy="8" r="4.2" fill="none" stroke="#0b1420" stroke-opacity=".45" stroke-width="1.2"/>',
  science: '<path d="M6 1.5h4M6.6 1.5v4.4L2.4 13.2A1.2 1.2 0 0 0 3.4 15h9.2a1.2 1.2 0 0 0 1-1.8L9.4 5.9V1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M4.2 10.5h7.6l1.4 2.9a.9.9 0 0 1-.8 1.3H3.6a.9.9 0 0 1-.8-1.3z"/>',
  culture: '<path d="M6 12.2V3.2l8-1.7v9" fill="none" stroke="currentColor" stroke-width="1.6"/><ellipse cx="4.2" cy="12.4" rx="2.4" ry="1.9"/><ellipse cx="12.2" cy="10.6" rx="2.4" ry="1.9"/>',
  faith: '<path d="M8 1c2.6 3 4.6 5.4 4.6 8.4A4.6 4.6 0 0 1 8 14.6a4.6 4.6 0 0 1-4.6-5.2C3.6 7.2 5 6 5.6 4.4c.6 1.6 1.4 2.4 2.2 2.8C8 5 7.6 3 8 1z"/>',
  pop: '<circle cx="8" cy="4.6" r="3"/><path d="M2 15c0-3.6 2.7-5.8 6-5.8s6 2.2 6 5.8z"/>',
  hex: '<path d="M8 1l6 3.5v7L8 15l-6-3.5v-7z"/>',
};
const icon = (k, cls = '') => `<svg class="hi hi-${k} ${cls}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${ICONS[k]}</svg>`;

const YIELDS = [
  ['food', '食物'], ['production', '生产力'], ['gold', '金币'], ['science', '科技'], ['culture', '文化'], ['faith', '信仰'],
];
// 宗教内容隐藏时（prefs.religion = false）不列「信仰」
const YV = () => YIELDS.filter(([k]) => noFaith(k));
const bestOf = (p) => { if (noFaith('faith') || p.strongest !== 'faith') return p.strongest; const lq = p.perCapitaVsNational || {}; return YV().map(([k]) => k).filter((k) => lq[k] != null).sort((a, b) => lq[b] - lq[a])[0] || null; };

// ---------- 极简 markdown → HTML ----------
function inline(s) {
  // 先切出行内代码，其余部分转义后处理粗体/斜体/链接/裸网址
  return s.split(/(`[^`]*`)/).map((part) => {
    if (/^`[^`]*`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
    let t = esc(part);
    const links = [];
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, txt, url) => { links.push(linkHtml(url, txt)); return `\u0000${links.length - 1}\u0000`; });
    t = t.replace(/https?:\/\/[^\s<>"，。；、）)（　]+[^\s<>"，。；、）)（　.,;:]/g, (u) => { links.push(linkHtml(u, u.length > 64 ? u.slice(0, 60) + '…' : u, true)); return `\u0000${links.length - 1}\u0000`; });
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    return t.replace(/\u0000(\d+)\u0000/g, (m, k) => links[+k]);
  }).join('');
}
function linkHtml(url, txt, raw) {
  const u = String(url).replace(/&amp;/g, '&');
  if (!/^https?:\/\//i.test(u)) return raw ? txt : `<span class="hl-ref">${txt}</span>`;
  return `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${txt}</a>`;
}
export function mdToHtml(md, { headingShift = 1 } = {}) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  // 按 | 切单元格，但忽略行内代码里的 | 和转义的 \|
  const cells = (l) => {
    const s = l.trim().replace(/^\|/, '').replace(/\|$/, '');
    const out = []; let cur = '', code = false;
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (ch === '`') code = !code;
      if (ch === '|' && !code && s[k - 1] !== '\\') { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out.map((c) => c.replace(/\\\|/g, '|'));
  };
  const LI = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      flush(); const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flush(); const n = Math.min(6, h[1].length + headingShift); out.push(`<h${n} class="md-h">${inline(h[2])}</h${n}>`); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { flush(); out.push('<hr>'); continue; }
    if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flush();
      const head = cells(l); const rows = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      out.push(`<div class="md-tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>/.test(l)) {
      flush(); const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      i--; out.push(`<blockquote>${mdToHtml(q.join('\n'), { headingShift })}</blockquote>`); continue;
    }
    if (LI.test(l)) {
      flush();
      // 收集整个列表块（含缩进的续行），按缩进建嵌套
      const block = [];
      for (; i < lines.length; i++) {
        const x = lines[i];
        if (LI.test(x)) block.push({ li: true, ind: x.match(LI)[1].replace(/\t/g, '    ').length, ord: /\d/.test(x.match(LI)[2]), text: x.match(LI)[3] });
        else if (x.trim() && /^\s+/.test(x) && block.length) block[block.length - 1].text += ' ' + x.trim();
        else if (!x.trim() && i + 1 < lines.length && (LI.test(lines[i + 1]) || /^\s{2,}\S/.test(lines[i + 1]))) continue;
        else break;
      }
      i--;
      out.push(renderList(block));
      continue;
    }
    if (!l.trim()) { flush(); continue; }
    para.push(l.trim());
  }
  flush();
  return out.join('\n');
}
function renderList(items) {
  let html = ''; const stack = [];
  for (const it of items) {
    while (stack.length && it.ind < stack[stack.length - 1].ind) html += `</li></${stack.pop().tag}>`;
    const top = stack[stack.length - 1];
    if (!top || it.ind > top.ind) { const tag = it.ord ? 'ol' : 'ul'; stack.push({ ind: it.ind, tag }); html += `<${tag}><li>`; }
    else html += '</li><li>';
    html += inline(it.text);
  }
  while (stack.length) html += `</li></${stack.pop().tag}>`;
  return html;
}

// ---------- 首次访问引导 ----------
function splash() {
  const el = document.createElement('div');
  el.id = 'help-splash';
  el.innerHTML = `<div class="hs-card" role="dialog" aria-labelledby="hs-title">
    <div class="hs-emblem">${icon('hex')}</div>
    <h1 id="hs-title">中华文明地图</h1>
    <p class="hs-lead">把中国的真实公开数据铺到一张 <b>25 公里六边形</b>网格上，再翻译成《文明》的语言。</p>
    <div class="hs-grid">
      <div>${icon('gold')}<b>金币 = GDP</b><span>食物、生产力、科技、文化、信仰都对应真实统计</span></div>
      <div>${icon('hex')}<b>每格约 541 km²</b><span>地形、资源、城市、奇观都按公开规则从数据算出</span></div>
      <div>${icon('science')}<b>数据可追溯</b><span>每个数字都能查到来源；按省摊分的数据会注明分辨率</span></div>
    </div>
    <p class="hs-how">拖动、滚轮缩放地图；点城市看城市视图，点土地看所在省；右下角切换<b>视角</b>；右上角 📖 <b>百科</b>查看口径与全部数据来源，<kbd>?</kbd> 看快捷键。</p>
    <p class="hs-credit">灵感来自 Andrej Karpathy 的 <a href="https://karpathy.ai/usaciv" target="_blank" rel="noopener noreferrer">USA Civilization</a>。</p>
    <div class="hs-actions"><button class="hs-go">开始探索</button><button class="hs-more">打开百科</button></div>
  </div>`;
  document.body.appendChild(el);
  const close = () => { lsSet(LS_KEY, '1'); el.remove(); };
  $('.hs-go', el).onclick = close;
  $('.hs-more', el).onclick = () => { close(); openAlmanac('about'); };
  // 不挡地图（原作直接进入地图）：只是一张可关闭的提示卡；用户一动地图就收起
  document.getElementById('map')?.addEventListener('pointerdown', () => { if (el.isConnected) close(); }, { once: true });
  
}

// ---------- 百科（Almanac） ----------
const PAGES = [
  ['about', '关于本图', '📜'], ['yields', '产出', '⭐'], ['provinces', '省份', '🏯'], ['terrain', '地形', '⛰️'],
  ['lenses', '视角', '🔍'], ['resources', '资源', '⛏️'], ['wonders', '奇观', '🏛️'],
  ['sources', '数据来源', '📚'], ['methods', '方法说明', '🧾', true], ['gaps', '已知缺口', '⚠️', true],
];
const OLD_TAB = { intro: 'about', about: 'about' };
let modalObs = null;
function trackCard(body, cls) {
  const card = body.closest('.modal-card'); card?.classList.add(cls);
  const modal = $('#modal'); const root = body.firstElementChild;
  modalObs?.disconnect();
  modalObs = new MutationObserver(() => { if (modal.classList.contains('hidden') || body.firstElementChild !== root) { card?.classList.remove(cls); modalObs.disconnect(); } });
  modalObs.observe(modal, { attributes: true, attributeFilter: ['class'] });
  modalObs.observe(body, { childList: true });
  return card;
}
async function openAlmanac(page = 'about', anchor) {
  page = OLD_TAB[page] || page; if (!RENDER[page]) page = 'about';
  const body = APP.openModal(`<div class="alm"><nav class="alm-nav" aria-label="百科目录"><h1>百科</h1>${PAGES.map(([id, n, ic, sub]) => `<button data-page="${id}"${sub ? ' class="sub"' : ''}><span class="ic">${ic}</span>${n}</button>`).join('')}</nav><article class="alm-page help-pane" tabindex="-1"></article></div>`);
  const card = trackCard(body, 'almanac');
  const pane = $('.alm-page', body);
  const show = async (id, anc) => {
    body.querySelectorAll('.alm-nav button').forEach((b) => { const on = b.dataset.page === id; b.classList.toggle('on', on); if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
    pane.innerHTML = '<div class="help-loading">载入中…</div>';
    try { pane.innerHTML = await RENDER[id](); } catch (e) { pane.innerHTML = `<p class="help-err">载入失败：${esc(e.message)}</p>`; console.error(e); }
    BIND[id]?.(pane, show);
    pane.scrollTop = 0; if (card) card.scrollTop = 0;
    if (anc) { const t = $(anc, pane); if (t) t.scrollIntoView({ block: 'start' }); }
  };
  body.querySelectorAll('.alm-nav button').forEach((b) => b.onclick = () => show(b.dataset.page));
  // 焦点留在对话框内
  card?.addEventListener('keydown', trapTab);
  await show(page, anchor);
  $('.alm-nav button.on', body)?.focus({ preventScroll: true });
}
function trapTab(e) {
  if (e.key !== 'Tab') return;
  const card = e.currentTarget; const f = [...card.querySelectorAll('button, a[href], input, select, summary, [tabindex="0"]')].filter((x) => x.offsetParent !== null);
  if (!f.length) return; const a = f[0], z = f[f.length - 1];
  if (e.shiftKey && document.activeElement === a) { z.focus(); e.preventDefault(); } else if (!e.shiftKey && document.activeElement === z) { a.focus(); e.preventDefault(); }
}
const h2 = (id) => { const p = PAGES.find((x) => x[0] === id); return `<h2 class="alm-h"><span class="ic">${p[2]}</span>${p[1]}</h2>`; };

// ---------- 快捷键（?） ----------
function openShortcuts() {
  const row = (keys, txt) => `<div class="kr"><span class="kk">${keys}</span><span>${txt}</span></div>`;
  const body = APP.openModal(`<div class="keys-root"><h2 class="alm-h"><span class="ic q">?</span>操作</h2>
    <div class="keys-cols">
      <section><h3>移动</h3>${row('拖动', '平移地图')}${row('<kbd>←</kbd><kbd>↑</kbd><kbd>→</kbd><kbd>↓</kbd> / <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd>', '按住平移')}${row('滚轮 / <kbd>+</kbd> <kbd>-</kbd>', '缩放')}${row('双击', '在该点放大')}${row('双指', '捏合缩放、平移')}${row('<kbd>0</kbd>', '回到全国')}${row('小地图', '点击或拖动跳转')}</section>
      <section><h3>探索</h3>${row('点城市', '城市视图')}${row('点土地', '所在省份')}${row('<kbd>/</kbd> / <kbd>Ctrl</kbd> <kbd>K</kbd>', '搜索')}${row('<kbd>L</kbd> / <kbd>Shift</kbd> <kbd>L</kbd>', '下一个 / 上一个视角')}${row('图例色带', '悬停或拖动只显示该区间')}${row('<kbd>R</kbd>', '资源图标开 / 关')}${row('<kbd>T</kbd>', '切换 日光 / 夜色 / 古舆 主题')}${row('<kbd>M</kbd>', '开关高铁流光与奇观星辉')}</section>
      <section><h3>面板</h3>${row('<kbd>?</kbd>', '本窗口')}${row('<kbd>Esc</kbd>', '依次关闭：弹窗 → 搜索 → 浮层（分享、产出报告、视角选择、图层）→ 抽屉 → 面板')}${row('📖 百科', '口径、规则与全部数据来源')}</section>
    </div>
    <p class="keys-foot">每个数字都来自公开数据，口径与出处见「百科 → 数据来源」。地址栏随时记录当前视图，复制即可分享同一画面。在输入框里打字时快捷键不生效（Esc 除外）。</p></div>`);
  trackCard(body, 'keys-card');
}

// ---------- 页面 ----------
// 图层 id → 中文图层名（「economy · energy」→「经济 · 能源」）
const LAYER_ZH = { economy: '经济', agriculture: '农业', energy: '能源', mining: '矿产', science: '科技', culture: '文化', religion: '宗教', livelihood: '民生', hazards: '灾害与环境', cities: '城市', civ: '产出合成', census: '七普', population: '人口', terrain: '地形', transport: '交通' };
const layerZh = (s) => String(s).split(/\s*[·+]\s*/).map((id) => LAYER_ZH[id] || APP.store?.meta(id)?.title?.replace(/（.*?）/g, '') || id).join(' · ');
const MAPPING = [
  ['gold', '金币', 'GDP（2025 县级生产总值摊到格）', 'economy'],
  ['food', '食物', '粮食产量（2025 分省校准）+ 种植业产值与牲畜', 'agriculture'],
  ['production', '生产力', '第二产业增加值 + 估算发电量 + 煤、油、气、矿产', 'economy · energy · mining'],
  ['science', '科技', 'R&D 经费 + 高校与科研机构 + Nature Index', 'science'],
  ['culture', '文化', '世界遗产、文保单位、博物馆、历史文化名城 + 旅游', 'culture'],
  ['faith', '信仰', '宗教场所（OSM / Wikidata）+ 按省调查比例估计的信众', 'religion'],
];
const MAPPING2 = [
  ['宜居', '收入、医疗、空气质量、公园', 'livelihood · hazards · culture'],
  ['城市与城区', '370 个城市单位（含 4 个直辖市、10 个兵团师市、11 个省直辖县级单位和港澳台）；城区按城市真实产业特色（学院、工业区、港口、商业中心……）', 'cities · civ'],
  ['市民', '当地真实劳动力结构（七普行业 / 职业构成）', 'census'],
  ['灾害', '地震、台风、洪水、滑坡、火山——地图上的「自然灾害」', 'hazards'],
];
const civ = () => APP.store.layers.civ;
const CLS = { strategic: '战略资源', luxury: '奢侈资源', bonus: '加成资源' };
const WKIND = { heritage: '世界文化遗产', natural: '世界自然遗产', park: '景区与博物馆', university: '高校', science: '大科学装置', religious: '宗教建筑', engineering: '工程' };

const RENDER = {
  async about() {
    const n = NATION || (NATION = await loadNation());
    const facts = n ? [
      ['统计范围', n.scope],
      n.pop?.value && ['人口', `${num(n.pop.value)} 人`, n.pop.src],
      n.gdp?.value && ['GDP', `${n.gdp.value.toLocaleString('zh-CN')} ${n.gdp.unit || ''}（${n.gdp.year || ''}）`, n.gdp.src],
      n.rdTotal?.value && ['R&D 经费', `${n.rdTotal.value.toLocaleString('zh-CN')} ${n.rdTotal.unit || ''}`, n.rdTotal.src],
      n.landHexes && ['大陆陆地格', `${n.landHexes.toLocaleString('zh-CN')} 格，平均每格 ${n.meanYieldPerHex} 点`],
      n.cities && ['城市', `${n.cities} 个城市单位（含 4 个直辖市、10 个兵团师市、11 个省直辖县级单位和港澳台）`],
      n.wonders && ['奇观', `${n.wonders} 座`],
    ].filter(Boolean) : [];
    const S = SRC || await srcPromise().catch(() => null);
    const top = S ? S.publishers.slice(0, 12).map((p) => esc(p.name)).join('、') : '';
    return `${h2('about')}
    <p class="help-disclaimer">本项目为数据可视化演示，地图不作为国界划定依据。本图为统计数据可视化示意图，非地图审核成品，国界线与行政区划以国家标准地图为准。南海诸岛、钓鱼岛等按自然资源部标准地图的版式绘制。</p>
    <p class="help-lead">这是一张用<b>真实公开数据</b>铺成的《文明》式地图，没有任何随机生成的内容。中国大陆被切成约两万个尖顶六边形（中心距 25 km，每格约 541 km²），每一格的地形、资源、产出都来自统计公报、普查、卫星栅格和开放地图。</p>
    <p>每格属于其中心所在的县；城市是地级单位（直辖市整体算一个），城市数字是全市（含所辖县）而不是城区。灵感与界面版式参考 Andrej Karpathy 的 <a href="https://karpathy.ai/usaciv" target="_blank" rel="noopener noreferrer">USA Civilization</a>（本项目代码与图形为独立实现，未复制原作代码或美术素材；如引用原作内容，以原作许可为准），这里用同样的思路做中国：${S ? `${S.counts.layers} 个图层、${S.counts.sources} 个去重后的数据来源` : '十余个数据领域'}。</p>
    ${facts.length ? `<h3>全国总览</h3><div class="help-facts">${facts.map(([k, v, s]) => `<div><span>${k}</span><b>${esc(v)}</b>${s ? `<small title="${esc(s)}">${esc(APP.store.humanize(s))}</small>` : ''}</div>`).join('')}</div>` : ''}
    <h3>怎么用</h3>
    <ul class="help-how">
      <li><b>地图</b>：拖动平移，滚轮缩放，双击放大，左下角小地图可直接跳转。悬停看格子摘要。</li>
      <li><b>城市与省</b>：点城市打开城市视图；点其他土地打开所在省。</li>
      <li><b>视角</b>：右下角工具条切换「视角」（地形、人口、收入……），「视角 ▾」里有全部分组，「更多字段…」可把任意数值字段涂到地图上。图例色带可以悬停或拖动，只显示某个区间。</li>
      <li><b>顶栏</b>：全国人口与六项产出，点开看定义、构成与省市排行。</li>
      <li><b>分享</b>：地址栏随时记录当前视图；「分享」按钮复制链接。</li>
    </ul>
    <h3>分辨率要诚实</h3>
    <p>格子是 25 km，但很多数据没有这么细：GDP 是<b>县级</b>值按面积 / 人口摊到格；R&D 除广东地市和直辖市外是<b>省级总额</b>的模型摊分；粮食是 2010 年作物格局校准到 2025 年<b>省级</b>总量；信众是<b>省级</b>调查比例 × 格人口。所以格级的金币、科技、食物、信仰都只是「真实总量的一种空间分配」，不是格内实测值。详见「已知缺口」。</p>
    <h3>源码</h3>
    <p>本站点源码：<a href="https://github.com/42zhangjing/chinacivmap" target="_blank" rel="noopener noreferrer">github.com/42zhangjing/chinacivmap</a>，基于开源项目 <a href="https://github.com/wanghao2025100-oss/chinacivmap" target="_blank" rel="noopener noreferrer">wanghao2025100-oss/chinacivmap</a>（代码为 MIT 许可；数据沿用各来源的原许可，见「数据来源」）。</p>
    <h3>致谢</h3>
    <ul>
      <li>数据：${top ? `${top} 等 ${S.counts.publishers} 个发布方` : '见「数据来源」'}，以及 OpenStreetMap 与维基百科的全体贡献者。各数据按其原许可使用，逐条见「数据来源」。行政区划边界：阿里云 DataV。</li>
      <li>《文明》（Sid Meier's Civilization）是 Firaxis Games / 2K 的作品；本项目只借用其概念作为数据的展示语言，与其无关联。不收录军事设施。</li>
      <li>前端：原生 JavaScript + Canvas 2D，图标与图形均为本项目自绘。</li>
    </ul>
    <p><button class="help-replay">重新显示首次访问引导</button> <button class="help-keys-btn">查看快捷键</button></p>`;
  },

  async yields() {
    const n = NATION || (NATION = await loadNation());
    const pm = n?.pointMeaning || {};
    const F = civ()?.civ?.yieldFormulas || {};
    const notes = civ()?.civ?.yieldNotes || [];
    const parts = (k) => (F[k]?.parts || []).map((p) => `<tr><td title="${esc(p.layer + '.' + p.field)}">${esc(APP.store.fieldMeta(p.layer, p.field)?.label || p.label || APP.store.humanize(p.field))}</td><td class="num">${Math.round(p.weight * 100)}%</td><td class="num">${p.nationalSum != null ? esc(num(p.nationalSum)) : '—'}</td><td>${esc(p.countyFrom ? APP.store.humanize(p.countyFrom) : (p.countySplit ? `格值按${p.countySplit === 'area' ? '面积' : '面积 × 人口密度'}拆到县` : '—'))}</td></tr>`).join('');
    return `${h2('yields')}
    <p class="help-note">六种产出都把<b>中国大陆陆地格的合计统一定为 100,000 点</b>，所以不同产出可以直接比较，城市、省的产出也可以直接相加。金币只由 GDP 换算：<b>${esc(pm.gold || '')}</b>。其余五项是加权合成，权重是设计选择，不是统计数。</p>
    <div class="md-tbl"><table class="help-map"><thead><tr><th>产出</th><th>真实数据</th><th>换算口径</th><th>图层</th></tr></thead><tbody>
    ${MAPPING.map(([k, name, data, layer]) => `<tr><td class="c-${k}">${icon(k)} ${name}</td><td>${data}</td><td>${esc(pm[k] || '')}</td><td title="${esc(layer)}">${esc(layerZh(layer))}</td></tr>`).join('')}
    ${MAPPING2.map(([name, data, layer]) => `<tr><td>${icon('hex')} ${name}</td><td colspan="2">${data}</td><td title="${esc(layer)}">${esc(layerZh(layer))}</td></tr>`).join('')}
    </tbody></table></div>
    ${YV().map(([k, name]) => F[k] ? `<h3 class="c-${k}">${icon(k)} ${name}</h3><div class="md-tbl"><table><thead><tr><th>分量（字段）</th><th>权重</th><th>大陆合计</th><th>县值来源</th></tr></thead><tbody>${parts(k)}</tbody></table></div>` : '').join('')}
    ${F.food?.formula ? `<p class="help-note"><b>公式</b>：${esc(F.food.formula.replace(/食物/g, '产出'))}</p>` : ''}
    ${notes.length ? `<h3>口径说明</h3><ul>${notes.map((x) => `<li title="${esc(x)}">${esc(APP.store.humanize(x))}</li>`).join('')}</ul>` : ''}`;
  },

  async provinces() {
    const P = (civ()?.provinces || []).slice();
    const NS = new Set([710000, 810000, 820000]);
    const ok = P.filter((p) => !NS.has(p.adcode) && p.yields);
    const rank = (key, get) => { const s = ok.slice().sort((a, b) => (get(b) ?? -1) - (get(a) ?? -1)); return new Map(s.map((p, k) => [p.adcode, k + 1])); };
    const rp = rank('pop', (p) => p.pop?.value), rg = rank('gdp', (p) => p.gdp?.value);
    const sorted = ok.sort((a, b) => (b.gdp?.value || 0) - (a.gdp?.value || 0));
    const ns = P.filter((p) => NS.has(p.adcode));
    return `${h2('provinces')}
    <p class="help-note">点地图上任意一块没有城市的土地，会打开它所在的省。省的数字是省级统计（不是城市之和），所以乡村也算在内。排名是「第 k / ${ok.length}」（${ok.length} 个省级单位，1 = 最大）。六项产出按县加总，单位是点（全国各 100,000）。台湾省、香港、澳门暂无可比统计数据，不参与排名。</p>
    <div class="md-tbl"><table class="prov-tbl"><thead><tr><th>省份</th><th class="num">人口</th><th class="num">GDP（亿元）</th>${YV().map(([k, n]) => `<th class="num c-${k}" title="${n}">${icon(k)}</th>`).join('')}<th>最突出</th></tr></thead><tbody>
    ${sorted.map((p) => `<tr data-prov="${p.adcode}"><td><span class="link">${esc(p.name)}</span></td><td class="num">${p.pop?.value != null ? (p.pop.value / 1e4).toLocaleString('zh-CN', { maximumFractionDigits: 0 }) + ' 万' : '—'}<small>第 ${rp.get(p.adcode)}</small></td><td class="num">${p.gdp?.value != null ? p.gdp.value.toLocaleString('zh-CN') : '—'}<small>第 ${rg.get(p.adcode)}</small></td>${YV().map(([k]) => `<td class="num">${p.yields?.[k] != null ? esc(num(p.yields[k])) : '—'}</td>`).join('')}<td class="nw">${bestOf(p) ? `${icon(bestOf(p))} 人均 ×${esc(p.perCapitaVsNational?.[bestOf(p)] ?? '')}` : ''}</td></tr>`).join('')}
    </tbody></table></div>
    ${ns.length ? `<p class="help-note">无大陆统计：${ns.map((p) => esc(p.name)).join('、')}——地图照常画出，面板显示「暂无可比统计数据」，不编造数字。</p>` : ''}
    <p class="help-note">来源：人口为各省 2025 年末常住人口（统计公报）；GDP 为各省 2025 年地区生产总值（精确到 0.1 亿元）；产出见「产出」页。</p>`;
  },

  async terrain() {
    const CL = APP.mods.civlenses || {};
    const H = civ()?.hex || {};
    const cnt = (arr) => { const m = new Map(); if (arr) for (let i = 0; i < arr.length; i++) { const v = arr[i]; if (v != null && APP.store.grid.county[i] >= 0) m.set(v, (m.get(v) || 0) + 1); } return m; };
    const ct = cnt(H.terrain), cr = cnt(H.relief), cf = cnt(H.feature);
    const T = CL.TERRAIN || {};
    const S = await srcPromise().catch(() => null);
    const doc = S?.docs.find((d) => d.id === 'terrain');
    return `${h2('terrain')}
    <p class="help-note">地形由每格的海拔、坡度、土地覆盖与气候按固定规则分类；颜色是本图的配色。格数只计国内陆地格。完整规则见下方 sources/terrain.md 原文。</p>
    <div class="terr-grid">${Object.entries(T).filter(([k]) => ct.get(k)).map(([k, [n, c]]) => `<div><i style="background:${c}"></i><b>${esc(n)}</b><span>${ct.get(k).toLocaleString('zh-CN')} 格</span></div>`).join('')}</div>
    <h3>地势与地貌</h3>
    <div class="terr-grid">${Object.entries(CL.RELIEF || {}).filter(([k]) => cr.get(k)).map(([k, n]) => `<div><i class="rel">${k === 'mountains' ? '⛰️' : k === 'hills' ? '〰' : '▭'}</i><b>${esc(n)}</b><span>${cr.get(k).toLocaleString('zh-CN')} 格</span></div>`).join('')}
    ${Object.entries(CL.FEATURE || {}).filter(([k, n]) => n && cf.get(k)).map(([k, n]) => `<div><i class="rel">${({ forest: '🌲', jungle: '🌴', marsh: '🌾', floodplain: '🌊', oasis: '🌵' })[k] || '◆'}</i><b>${esc(n)}</b><span>${cf.get(k).toLocaleString('zh-CN')} 格</span></div>`).join('')}</div>
    ${doc ? `<h3>分类规则（sources/terrain.md）</h3><article class="md">${mdToHtml(doc.md, { headingShift: 2 })}</article>` : ''}`;
  },

  async lenses() {
    const groups = APP.lensGroups ? APP.lensGroups() : [];
    const titleOf = (id) => APP.store.meta(id)?.title || id;
    const cur = APP.state.lens?.id;
    const item = (L) => `<li${L.id === cur ? ' class="on"' : ''}><button class="lens-go" data-id="${esc(L.id)}">${esc(L.label)}</button>${L.desc ? `<span class="ld">${esc(L.desc)}</span>` : ''}${(L.layers || []).length ? `<span class="ll">${L.layers.map((id) => `<i>${esc(titleOf(id))}</i>`).join('')}</span>` : ''}</li>`;
    const more = APP.LENSES.filter((L) => L.more && (L.moreAvailable ? L.moreAvailable() : true));
    const byLayer = new Map(); for (const L of more) { if (!byLayer.has(L.group)) byLayer.set(L.group, []); byLayer.get(L.group).push(L); }
    const nCur = groups.reduce((s, g) => s + g.lenses.length, 0);
    return `${h2('lenses')}
    <p class="help-note">视角把一个指标涂到每一格上。县级统计按每格 7 个采样点覆盖的份额分到格；小于一格的城区落到驻地所在格；中位数类指标按人口加权平均。图例直方图统计的是格数，悬停或拖动色带可只显示某个区间。共 ${nCur} 个分组视角，另有 ${more.length} 个逐字段视角。点名称即可切换。</p>
    ${groups.map((g) => `<section class="lens-group"><h3>${g.icon} ${esc(g.name)} <small>${g.lenses.length}</small></h3><ul class="lens-list">${g.lenses.map(item).join('')}</ul></section>`).join('')}
    <section class="lens-group"><h3>更多字段 <small>${more.length}</small></h3>${[...byLayer].map(([g, list]) => `<details><summary>${esc(g)} <small>${list.length}</small></summary><ul class="lens-list compact">${list.map(item).join('')}</ul></details>`).join('')}</section>`;
  },

  async resources() {
    const R = civ()?.resources || {}; const n = NATION || (NATION = await loadNation());
    const rules = civ()?.civ?.resourceRules || {};
    const E = APP.mods.civlenses?.RES_EMOJI || {};
    const by = {}; for (const [k, r] of Object.entries(R)) (by[r.class] ||= []).push([k, r]);
    return `${h2('resources')}
    <p class="help-note">资源标在格上：每格最多一种（${esc(rules.priority || '战略 > 奢侈 > 加成')}）。每种资源的入选门槛写在「规则」列；格数反映制图覆盖，不等于储量或产量。按 <kbd>R</kbd> 开关资源图标。</p>
    ${['strategic', 'luxury', 'bonus'].filter((c) => by[c]).map((c) => `<h3>${CLS[c]} <small>${by[c].length} 种</small></h3><div class="md-tbl"><table class="res-tbl"><thead><tr><th>资源</th><th>规则</th><th class="num">格数</th></tr></thead><tbody>
      ${by[c].sort((a, b) => (b[1].hexes || 0) - (a[1].hexes || 0)).map(([k, r]) => `<tr><td><span class="res-med res-${c}">${E[k] || '◆'}</span>${esc(r.label)}</td><td>${esc(r.rule || '')}</td><td class="num">${(n?.resources?.[k] ?? r.hexes ?? '—').toLocaleString?.('zh-CN') ?? '—'}</td></tr>`).join('')}
      </tbody></table></div>`).join('')}
    ${rules.precision ? `<p class="help-note">${esc(rules.precision)}</p>` : ''}${rules.nonStats ? `<p class="help-note">${esc(rules.nonStats)}</p>` : ''}`;
  },

  async wonders() {
    const W = civ()?.wonders || []; const rules = civ()?.civ?.wonderRules || [];
    const by = new Map(); for (const w of W) { if (!by.has(w.kind)) by.set(w.kind, []); by.get(w.kind).push(w); }
    return `${h2('wonders')}
    <p class="help-note">共 ${W.length} 座奇观，按公开规则排名选出（不是主观挑选）：</p>
    <ul>${rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
    ${[...by].map(([k, list]) => `<h3>${esc(WKIND[k] || k)} <small>${list.length}</small></h3><div class="won-list">${list.map((w) => `<button class="won" data-hex="${w.hex ?? ''}" title="${esc(w.rule || '')}"><b>${esc(w.name)}</b><span>${w.metric ? `${esc(w.metric)} ${w.value != null ? esc(num(w.value)) : ''}${esc(w.unit || '')}` : ''}</span></button>`).join('')}</div>`).join('')}`;
  },

  async sources() {
    const S = await srcPromise();
    const lt = Object.fromEntries(S.layers.map((l) => [l.id, l.title]));
    const pubs = S.publishers.map((p, pi) => `<details class="pub" data-pi="${pi}"${pi < 3 ? ' open' : ''}><summary><b>${esc(p.name)}</b><span class="cnt">${p.count}</span></summary><ol>
      ${p.sources.map((s) => {
        const name = s.names[0] || s.url;
        const link = /^https?:\/\//i.test(s.url) ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>` : `<span>${esc(name)}</span>${s.url ? ` <small class="mono">${esc(s.url)}</small>` : ''}`;
        const meta = [s.publisher.length && s.publisher.join(' / ') !== p.name ? esc(s.publisher.join(' / ')) : '', s.license.length ? `许可：${esc(s.license.join(' / '))}` : '', s.year.length ? `年份：${esc(s.year.join(' / '))}` : '', s.retrieved.length ? `获取：${esc(s.retrieved.join(' / '))}` : ''].filter(Boolean).join(' · ');
        return `<li data-q="${esc((s.names.join(' ') + ' ' + s.publisher.join(' ') + ' ' + p.name + ' ' + s.url + ' ' + s.layers.map((id) => lt[id] || id).join(' ')).toLowerCase())}">${link}
          ${s.names.length > 1 ? `<div class="alt">另见：${s.names.slice(1).map(esc).join('；')}</div>` : ''}
          ${meta ? `<div class="meta">${meta}</div>` : ''}
          ${s.notes.length ? `<div class="note">${s.notes.map(inline).join('<br>')}</div>` : ''}
          <div class="ul">${s.layers.map((id) => `<i data-doc="${esc(id)}" title="查看方法说明">${esc(lt[id] || id)}</i>`).join('')}</div></li>`;
      }).join('')}</ol></details>`).join('');
    return `${h2('sources')}
    <p class="help-note">${S.counts.layers} 个图层共登记 ${S.counts.rawSources} 条来源记录，按链接去重后为 <b>${S.counts.sources}</b> 个来源，来自 <b>${S.counts.publishers}</b> 个发布方（同一机构的不同写法已合并）。每条下方是用到它的图层，点击可看该领域的方法说明。</p>
    <div class="src-tools"><input type="search" class="src-filter" placeholder="筛选：机构、数据名、图层…"><button class="src-all">全部展开</button><span class="src-n"></span></div>
    <div class="src-layers">${S.layers.map((l) => `<span title="${esc(l.year || '')}"><b>${esc(l.title)}</b> ${l.nSources}</span>`).join('')}</div>
    <div class="pubs">${pubs}</div>
    <p class="help-note">边界：阿里云 DataV 省 / 地 / 县三级（约 2022–2023 版）。所有数据于表中「获取」日期下载；处理方法见「方法说明」。</p>`;
  },

  async methods() {
    const S = await srcPromise();
    return `${h2('methods')}<p class="help-note">每个数据领域的说明文档（sources/*.md 原文）：数据来源、处理方法、《文明》映射、抽查结果与缺口。</p>
    <div class="doc-pick">${S.docs.map((d, k) => `<button data-doc="${esc(d.id)}"${k === 0 ? ' class="on"' : ''}>${esc(d.layerTitle || d.id)}</button>`).join('')}</div>
    <select class="doc-select">${S.docs.map((d) => `<option value="${esc(d.id)}">${esc(d.layerTitle || d.id)}</option>`).join('')}</select>
    <article class="md doc-body"></article>`;
  },

  async gaps() {
    const S = await srcPromise();
    return `${h2('gaps')}
    <div class="gap-cards">
      <div><h4>台湾、香港、澳门</h4><p>大陆统计数据普遍不含港澳台。台湾省在本图只有一个省级单位（adcode 710000，标为无统计）；港澳台县域的格六种产出为空（null），不混用不同口径。地理类事实（地形、资源、OSM 点位、WorldPop 人口、港澳 2021 普查）照常显示。</p></div>
      <div><h4>南海诸岛（三沙市）</h4><p>岛礁远小于一格（约 541 km²），不进六边形网格，统计上只保留在县表中：城市中心格为空，GDP 无公开值，金币记为空。地图上按自然资源部标准地图的版式画出：断续线（10 段，含台湾岛以东一段）与岛礁按真实位置绘制，全国尺度时右下角另有「南海诸岛」附图（点击打开三沙市）。数据来自 DataV.GeoAtlas 全国边界与三沙市边界。</p></div>
      <div><h4>分辨率</h4><p>每格约 541 km²，但许多数据只有县级或省级：GDP 县级摊分；R&D 多为省级总额模型摊分；粮食为 2010 年作物格局校准到省级；信众为省级调查比例 × 人口；${(() => { const n = (civ()?.cities || []).filter((c) => /^省级/.test(c.citizenResolution || '')).length; return n ? n + ' 个城市' : '多数城市'; })()}的市民只有省级职业构成。格值是空间分配，不是实测。</p></div>
      <div><h4>覆盖偏差</h4><p>OSM 庙宇在东南沿海覆盖率高，清真寺覆盖率低；油气没有分省原油产量，石油只按「存在」计，产油城市生产力被低估；知名度代理（维基浏览量）不等于游客量。</p></div>
      <div><h4>不收录</h4><p>不收录军事设施或军民两用设施；没有数据依据的内容（如引水渠）不生成。没有数据就留空，不编造。</p></div>
    </div>
    <h3>各领域文档中的缺口原文</h3>
    ${S.docs.filter((d) => d.gaps.length).map((d) => `<details class="gap-doc"><summary>${esc(d.layerTitle || d.id)} <small>${d.gaps.map((g) => esc(g.heading)).join(' · ')}</small></summary><div class="md">${d.gaps.map((g) => `<h4 class="md-h">${inline(g.heading)}</h4>${mdToHtml(g.md, { headingShift: 3 })}`).join('')}</div></details>`).join('')}`;
  },
};

const BIND = {
  about(pane) {
    $('.help-replay', pane).onclick = () => { APP.closeModal(); splash(); };
    $('.help-keys-btn', pane).onclick = () => openShortcuts();
  },
  lenses(pane) {
    pane.querySelectorAll('.lens-go').forEach((b) => b.onclick = () => {
      const L = APP.LENSES.find((x) => x.id === b.dataset.id); if (!L) return;
      APP.closeModal(); APP.setLens(L);
    });
  },
  provinces(pane) {
    pane.querySelectorAll('tr[data-prov]').forEach((tr) => tr.onclick = () => {
      const ad = +tr.dataset.prov; APP.closeModal();
      if (APP.openProvince) APP.openProvince(ad); else APP.focusPlace({ kind: 'province', ad });
    });
  },
  wonders(pane) {
    pane.querySelectorAll('.won[data-hex]').forEach((b) => b.onclick = () => {
      const i = +b.dataset.hex; if (!(b.dataset.hex !== '' && i >= 0)) return;
      APP.closeModal(); APP.map.flyToHexes([i], 70); APP.map.selected = i; APP.map.requestFrame();
    });
  },
  sources(pane, show) {
    const inp = $('.src-filter', pane), n = $('.src-n', pane);
    const apply = () => {
      const q = inp.value.trim().toLowerCase(); let shown = 0;
      pane.querySelectorAll('.pub').forEach((d) => {
        let k = 0;
        d.querySelectorAll('li').forEach((li) => { const ok = !q || li.dataset.q.includes(q); li.hidden = !ok; if (ok) k++; });
        d.hidden = !k; if (q && k) d.open = true; shown += k;
      });
      n.textContent = q ? `匹配 ${shown} 条` : '';
    };
    inp.oninput = apply;
    $('.src-all', pane).onclick = (e) => { const all = [...pane.querySelectorAll('.pub')]; const open = !all.every((d) => d.open); all.forEach((d) => (d.open = open)); e.target.textContent = open ? '全部收起' : '全部展开'; };
    pane.querySelectorAll('[data-doc]').forEach((el) => el.onclick = () => show('methods').then(() => pickDoc(pane, el.dataset.doc)));
  },
  methods(pane) {
    pane.querySelectorAll('.doc-pick button').forEach((b) => b.onclick = () => pickDoc(pane, b.dataset.doc));
    $('.doc-select', pane).onchange = (e) => pickDoc(pane, e.target.value);
    pickDoc(pane, SRC.docs[0]?.id);
  },
};
// 开发者路径（pipeline/*.mjs、raw/…、data/layers/…）不出现在正文：整段（段落 / 列表项 / 代码块）移到页尾折叠区，
// 表格和标题里的路径替换成「（见开发者区）」，原文也放进折叠区。
const DEV_RE = /(?:pipeline|raw|data\/layers|web\/data|lib)\/[\w./*{}<>-]+|\b[\w-]+\.mjs\b/g;
function devFold(body, file) {
  const dev = [];
  for (const el of [...body.querySelectorAll('p, li, pre, blockquote')]) {
    if (el.closest('details.dev-fold') || !DEV_RE.test(el.textContent)) { DEV_RE.lastIndex = 0; continue; }
    DEV_RE.lastIndex = 0;
    if (el.closest('li, blockquote') && el.tagName === 'P') continue; // 交给外层
    dev.push(el.outerHTML); el.remove();
  }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts = []; while (walker.nextNode()) texts.push(walker.currentNode);
  for (const t of texts) {
    if (!DEV_RE.test(t.nodeValue)) { DEV_RE.lastIndex = 0; continue; }
    DEV_RE.lastIndex = 0;
    const paths = t.nodeValue.match(DEV_RE) || [];
    dev.push(`<p class="mono">${paths.map((p) => esc(p)).join('、')}</p>`);
    t.nodeValue = t.nodeValue.replace(DEV_RE, '（见页尾「开发者」）');
  }
  body.querySelectorAll('ul, ol').forEach((l) => { if (!l.children.length) l.remove(); });
  body.insertAdjacentHTML('beforeend', `<details class="dev-fold"><summary>开发者：文件与处理脚本</summary><p class="mono">${esc(file)}</p>${dev.join('')}</details>`);
}
function pickDoc(pane, id) {
  const d = SRC?.docs.find((x) => x.id === id); const body = $('.doc-body', pane); if (!d || !body) return;
  pane.querySelectorAll('.doc-pick button').forEach((b) => b.classList.toggle('on', b.dataset.doc === id));
  const sel = $('.doc-select', pane); if (sel) sel.value = id;
  body.innerHTML = mdToHtml(d.md, { headingShift: 1 });
  devFold(body, `sources/${d.id}.md`);
  const pick = $('.doc-pick', pane);
  if (pick && pane.scrollTop > pick.offsetTop) pane.scrollTop = Math.max(0, pick.offsetTop - 60);
}

async function loadNation() {
  try {
    const L = APP.store.layers.civ || (APP.store.has('civ') ? await APP.store.layer('civ') : null);
    if (L?.nation) return L.nation;
  } catch (e) { console.warn('help: civ layer', e); }
  try { return (await srcPromise()).nation; } catch { return null; }
}

// ---------- 键盘 ----------
function isOpen(cls) { const m = $('#modal'); return m && !m.classList.contains('hidden') && $(`#modal-body .${cls}`); }
const held = new Set(); let panRaf = 0, panT = 0;
const PAN = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], a: [-1, 0], d: [1, 0], w: [0, -1], s: [0, 1], A: [-1, 0], D: [1, 0], W: [0, -1], S: [0, 1] };
function panLoop(t) {
  const map = APP.map; if (!held.size || !map) { panRaf = 0; return; }
  const dt = Math.min(0.05, (t - (panT || t)) / 1000); panT = t;
  let dx = 0, dy = 0; for (const k of held) { dx += PAN[k][0]; dy += PAN[k][1]; }
  if (dx || dy) { const n = Math.hypot(dx, dy); map._touched = true; map.ox += (dx / n) * 750 * dt / map.k; map.oy += (dy / n) * 750 * dt / map.k; map.requestFrame(); }
  panRaf = requestAnimationFrame(panLoop);
}
function blocked(t) {
  if (!t) return false;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return true;
  return !!t.closest?.('.tb-pop, .tb-report, #legend, .share-pop, #explorer, #advisors');
}
function onKey(e) {
  const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { const s = $('#search'); if (s) { e.preventDefault(); APP.closeModal(); s.focus(); s.select(); } return; }
  if (e.ctrlKey || e.metaKey || e.altKey || typing) return;
  if (e.key === '?' || e.key === '？' || (e.key === '/' && e.shiftKey)) { e.preventDefault(); if (APP.openShortcuts !== openShortcuts) return APP.openShortcuts(); if (isOpen('keys-root')) APP.closeModal(); else { $('#help-splash')?.remove(); openShortcuts(); } return; }
  if (APP.urlState) return; // urlstate 模块已接管平移 / 缩放 / 搜索 / L / R 键（捕获阶段），这里不重复处理
  if ($('#help-splash')) return;
  const m = $('#modal'); if (m && !m.classList.contains('hidden')) return;
  const map = APP.map; if (!map) return;
  if (e.key === '+' || e.key === '=') { map._touched = true; map.zoomAt(map.W / 2, map.H / 2, 1.5); e.preventDefault(); }
  else if (e.key === '-' || e.key === '_') { map._touched = true; map.zoomAt(map.W / 2, map.H / 2, 1 / 1.5); e.preventDefault(); }
  else if (e.key === '0') { map.home(); e.preventDefault(); }
  else if (e.key === '/') { const s = $('#search'); if (s) { s.focus(); e.preventDefault(); } }
  else if (PAN[e.key] && !blocked(t)) { e.preventDefault(); held.add(e.key); if (!panRaf) { panT = 0; panRaf = requestAnimationFrame(panLoop); } }
}
function onKeyUp(e) { held.delete(e.key); if (e.key.length === 1) { held.delete(e.key.toLowerCase()); held.delete(e.key.toUpperCase()); } }

// ---------- 安装 ----------
// 给 app 增加：app.openAlmanac(page?, anchor?)、app.openShortcuts()、app.openHelp(tab)（旧名，映射到百科页面）
export async function install(app) {
  APP = app;
  if (!document.querySelector('link[data-mod="help"]')) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'css/help.css'; link.dataset.mod = 'help';
    document.head.appendChild(link);
  }
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', () => held.clear());
  app.openAlmanac = openAlmanac;
  app.openShortcuts = openShortcuts;
  app.openHelp = (tab, anchor) => openAlmanac(tab, anchor); // 兼容旧调用：openHelp('methods') 等
  if (!lsGet(LS_KEY)) splash();
  loadNation().then((n) => { NATION = n; });
  // sources.json（约 390 KB）只在打开百科时载入（首屏不预载）
  if (/^#(help|almanac)/.test(location.hash)) { const t = location.hash.split('/')[1]; openAlmanac(RENDER[t] ? t : 'about'); }
}

