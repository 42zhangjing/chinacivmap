// 🏅 神州图鉴与探索勋章（atlas.js）
//   · 全本地持久化（localStorage['chinaciv.atlas.v1']），自动记录玩家点亮的省份、奇观、战略资源与成就勋章
//   · 供游戏中心「图鉴」页签与顾问团拓展入口展示；达成新勋章时弹出克制的鎏金徽章提示
const KEY = 'chinaciv.atlas.v1';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const BADGES = [
  { id: 'first_step', ic: '🧭', name: '初探神州', desc: '点亮任意 3 个省级行政区' },
  { id: 'half_china', ic: '🗺️', name: '纵横半壁', desc: '点亮 17 个省级行政区' },
  { id: 'all_china', ic: '🐉', name: '遍览九州', desc: '点亮全部 34 个省级行政区' },
  { id: 'night_owl', ic: '🌃', name: '夜游神州', desc: '切换至「华灯夜色」卫星夜光舆图' },
  { id: 'ancient', ic: '📜', name: '古卷藏家', desc: '切换至「青铜古舆」典藏模式' },
  { id: 'surveyor', ic: '📏', name: '千里测绘师', desc: '使用「千里纵览」剖开中国地形剖面' },
  { id: 'wonder10', ic: '🏯', name: '奇观巡礼', desc: '发现 10 座中华奇观' },
  { id: 'geoguessr', ic: '📍', name: '舆图神算', desc: '在「地图盲猜」单轮斩获 4,500+ 分' },
  { id: 'settler_pro', ic: '🏰', name: '天府慧眼', desc: '在「开局选址大师」选出 ≥92% 最优宝地' },
  { id: 'ruler', ic: '🏛️', name: '治国能臣', desc: '完成任意一局十年「治国沙盘」' },
  { id: 'golden_age', ic: '👑', name: '盛世黄金时代', desc: '在「治国沙盘」中斩获 S 级执政评价' },
];

let APP = null, STORE = null;
let data = load();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return {
        provs: Array.isArray(raw.provs) ? raw.provs : [],
        wonders: Array.isArray(raw.wonders) ? raw.wonders : [],
        resources: Array.isArray(raw.resources) ? raw.resources : [],
        badges: Array.isArray(raw.badges) ? raw.badges : [],
        sandboxRanks: raw.sandboxRanks || {},
      };
    }
  } catch { /* */ }
  return { provs: [], wonders: [], resources: [], badges: [], sandboxRanks: {} };
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* */ }
}

function showBadgeToast(b) {
  let el = document.getElementById('atlas-toast');
  if (!el) {
    el = document.createElement('div'); el.id = 'atlas-toast';
    document.body.appendChild(el);
  }
  el.innerHTML = `<span class="at-ic">${b.ic}</span><div><small>勋章解锁</small><b>${esc(b.name)}</b><span>${esc(b.desc)}</span></div>`;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 3200);
}

function unlock(id) {
  if (data.badges.includes(id)) return;
  const b = BADGES.find((x) => x.id === id); if (!b) return;
  data.badges.push(id);
  save();
  showBadgeToast(b);
}

function visitProvince(ad) {
  ad = +ad; if (!ad) return;
  if (!data.provs.includes(ad)) {
    data.provs.push(ad); save();
    if (data.provs.length >= 3) unlock('first_step');
    if (data.provs.length >= 17) unlock('half_china');
    if (data.provs.length >= 34) unlock('all_china');
  }
}

function visitHex(i) {
  const c = STORE?.countyOfHex(i);
  if (c) visitProvince(c.prov);
  const civ = STORE?.layers?.civ;
  if (!civ) return;
  const wids = civ.wondersByHex?.[i] || [];
  let changed = false;
  for (const id of wids) if (!data.wonders.includes(id)) { data.wonders.push(id); changed = true; }
  const r = civ.hex?.resource?.[i];
  if (r && civ.resources?.[r]?.class === 'strategic' && !data.resources.includes(r)) { data.resources.push(r); changed = true; }
  if (changed) {
    save();
    if (data.wonders.length >= 10) unlock('wonder10');
  }
}

function visitCity(ad) {
  const c = (STORE?.layers?.civ?.cities || []).find((x) => x.adcode === +ad);
  if (!c) return;
  visitProvince(c.prov);
  let changed = false;
  for (const wid of c.wonders || []) if (!data.wonders.includes(wid)) { data.wonders.push(wid); changed = true; }
  if (changed) {
    save();
    if (data.wonders.length >= 10) unlock('wonder10');
  }
}

function renderHtml() {
  const civ = STORE?.layers?.civ || {};
  const provs = (civ.provinces || []).slice().sort((a, b) => a.adcode - b.adcode);
  const stratRes = Object.entries(civ.resources || {}).filter(([, v]) => v.class === 'strategic');
  const E = APP.mods?.civlenses?.RES_EMOJI || {};
  const provSet = new Set(data.provs), resSet = new Set(data.resources), badgeSet = new Set(data.badges);
  const wTotal = (civ.wonders || []).length || 80;

  return `<div class="at-wrap">
    <div class="at-summary">
      <div><b>${data.provs.length} / ${provs.length || 34}</b><span>已探索省区</span></div>
      <div><b>${data.wonders.length} / ${wTotal}</b><span>已发现奇观</span></div>
      <div><b>${data.resources.length} / ${stratRes.length}</b><span>战略资源</span></div>
      <div><b>${data.badges.length} / ${BADGES.length}</b><span>荣誉勋章</span></div>
    </div>

    <div class="at-sec">🏅 荣誉勋章</div>
    <div class="at-badges">${BADGES.map((b) => {
      const ok = badgeSet.has(b.id);
      return `<div class="at-badge${ok ? ' on' : ''}" title="${esc(b.desc)}"><span class="ic">${b.ic}</span><b>${esc(b.name)}</b><small>${esc(b.desc)}</small></div>`;
    }).join('')}</div>

    <div class="at-sec">🗺️ 九州足迹 <small>点击可飞往该省</small></div>
    <div class="at-provs">${provs.map((p) => {
      const ok = provSet.has(p.adcode);
      const short = p.name.replace(/(壮族|回族|维吾尔)?自治区$|特别行政区$|[省市]$/, '');
      return `<button type="button" class="at-p${ok ? ' on' : ''}" data-at-prov="${p.adcode}" title="${esc(p.name)}${ok ? '（已探索）' : '（未探索）'}">${esc(short)}</button>`;
    }).join('')}</div>

    <div class="at-sec">⛏️ 战略资源图鉴</div>
    <div class="at-res">${stratRes.map(([k, v]) => `<span class="at-r${resSet.has(k) ? ' on' : ''}" title="${esc(v.rule || '')}">${E[k] || '◆'} ${esc(v.label)}</span>`).join('')}</div>

    <div class="at-note">探索进度自动保存在本机浏览器中。漫游地图、打开城市与省份、使用纵览工具或完成挑战即可逐步点亮。</div>
  </div>`;
}

function openModal() {
  const body = APP.openModal(`<div class="at-modal"><h2 class="at-mh">🏅 神州探索图鉴</h2>${renderHtml()}</div>`);
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-at-prov]'); if (!b) return;
    APP.closeModal();
    APP.openProvince ? APP.openProvince(+b.dataset.atProv) : APP.focusPlace({ kind: 'province', ad: +b.dataset.atProv });
  });
}

export async function install(app) {
  APP = app; STORE = app.store;
  if (!document.getElementById('css-atlas')) {
    const st = document.createElement('style'); st.id = 'css-atlas';
    st.textContent = `
      #atlas-toast{position:fixed;right:16px;top:calc(var(--topbar-h) + 50px);z-index:65;display:flex;align-items:center;gap:10px;padding:9px 14px;border-radius:6px;background:linear-gradient(135deg,rgba(48,38,16,0.96),rgba(14,22,34,0.97));border:1px solid var(--gold-bright);box-shadow:0 8px 28px #000b;color:var(--ink);opacity:0;transform:translateX(20px);pointer-events:none;transition:opacity .25s,transform .25s;}
      #atlas-toast.show{opacity:1;transform:translateX(0);}
      #atlas-toast .at-ic{font-size:24px;}
      #atlas-toast small{display:block;font-size:10px;letter-spacing:.15em;color:var(--gold);}
      #atlas-toast b{display:block;font:700 14px var(--serif);color:var(--gold-bright);}
      #atlas-toast span{display:block;font-size:11.5px;color:var(--ink-dim);}
      .at-mh{margin:0 0 12px;font:700 20px var(--serif);color:var(--gold-bright);letter-spacing:.1em;}
      .at-summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px;}
      .at-summary>div{padding:7px 6px;border-radius:5px;background:rgba(0,0,0,0.28);border:1px solid var(--line-soft);text-align:center;}
      .at-summary b{display:block;font:700 15px var(--serif);color:var(--gold-bright);}
      .at-summary span{font-size:10.5px;color:var(--ink-dim);}
      .at-sec{font:600 12px var(--serif);letter-spacing:.12em;color:var(--gold);margin:12px 0 6px;border-bottom:1px solid var(--line-soft);padding-bottom:3px;display:flex;justify-content:space-between;}
      .at-sec small{font:400 10.5px var(--sans);color:var(--ink-dim);letter-spacing:0;}
      .at-badges{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;}
      .at-badge{padding:7px 8px;border-radius:5px;border:1px solid rgba(255,255,255,0.08);background:rgba(0,0,0,0.25);opacity:0.45;filter:grayscale(0.7);}
      .at-badge.on{opacity:1;filter:none;border-color:var(--gold);background:linear-gradient(135deg,rgba(104,80,30,0.32),rgba(14,22,34,0.65));}
      .at-badge .ic{font-size:18px;margin-right:5px;vertical-align:-2px;}
      .at-badge b{font:600 12.5px var(--serif);color:var(--gold-bright);}
      .at-badge small{display:block;margin-top:3px;font-size:10.5px;color:var(--ink-dim);line-height:1.35;}
      .at-provs{display:flex;flex-wrap:wrap;gap:4px;}
      .at-p{padding:3px 8px;border-radius:4px;border:1px solid rgba(255,255,255,0.1);background:rgba(0,0,0,0.26);color:var(--ink-dim);font:12px var(--serif);}
      .at-p.on{border-color:var(--gold);background:rgba(201,164,92,0.2);color:var(--gold-bright);}
      .at-p:hover{border-color:var(--gold-bright);}
      .at-res{display:flex;flex-wrap:wrap;gap:4px;}
      .at-r{padding:2px 7px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(0,0,0,0.22);color:var(--ink-dim);font-size:11.5px;opacity:0.45;}
      .at-r.on{opacity:1;border-color:#c46a5a;background:rgba(160,64,48,0.22);color:var(--ink);}
      .at-note{margin-top:10px;font-size:11px;color:var(--ink-dim);}
    `;
    document.head.appendChild(st);
  }

  // 自动挂钩探索行为
  window.addEventListener('provview:change', (e) => { if (e.detail?.adcode) visitProvince(e.detail.adcode); });
  if (Array.isArray(app.onCityChange)) app.onCityChange.push((ad) => { if (ad) visitCity(ad); });
  app.onHexClick.push((i) => { if (i >= 0) visitHex(i); return false; });
  if (Array.isArray(app.tiles?.onThemeChange)) {
    app.tiles.onThemeChange.push((th) => {
      if (th === 'night') unlock('night_owl');
      if (th === 'parchment') unlock('ancient');
    });
  }
  const origCorr = app.openCorridor;
  if (typeof origCorr === 'function') {
    app.openCorridor = (...a) => { unlock('surveyor'); return origCorr(...a); };
  }

  // 注册进顾问团拓展条（避免挤占顶栏）
  app.councilExtras.push({ label: '图鉴', title: '神州探索图鉴与荣誉勋章', icon: '🏅', onclick: openModal });

  app.atlas = {
    open: openModal,
    renderHtml,
    unlock,
    visitProvince,
    visitHex,
    recordSandbox(scId, rank) {
      data.sandboxRanks[scId] = rank; save();
      unlock('ruler');
      if (rank === 'S') unlock('golden_age');
    },
    recordGeoScore(pts) { if (pts >= 4500) unlock('geoguessr'); },
    recordSettlerRatio(r) { if (r >= 0.92) unlock('settler_pro'); },
  };
}
