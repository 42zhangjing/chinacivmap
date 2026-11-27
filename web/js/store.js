// 数据加载与查询
const cache = new Map();
async function j(url) {
  // 失败的请求不缓存：下次调用重新下载（否则断网一次后要刷新页面才能恢复）
  if (!cache.has(url)) cache.set(url, fetch(url).then((r) => { if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }).catch((e) => { cache.delete(url); throw e; }));
  return cache.get(url);
}

export const store = {
  grid: null, manifest: null, table: null, layers: {},
  async init() {
    [this.grid, this.manifest] = await Promise.all([j('data/grid.json'), j('data/manifest.json')]);
    const g = this.grid;
    // 县表 → 对象
    this.counties = g.counties.map(([adcode, name, city, prov, lon, lat, areaKm2], idx) => ({ idx, adcode, name, city, prov, lon, lat, areaKm2 }));
    this.countyByAd = new Map(this.counties.map((c) => [c.adcode, c]));
    this.hexesOfCounty = new Map(); this.hexesOfCity = new Map(); this.hexesOfProv = new Map();
    const push = (m, k, i) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(i); };
    for (let i = 0; i < g.count; i++) {
      const ci = g.county[i]; if (ci < 0) continue;
      const c = this.counties[ci];
      push(this.hexesOfCounty, c.adcode, i); push(this.hexesOfCity, c.city, i); push(this.hexesOfProv, c.prov, i);
    }
    this.layerIds = new Set(this.manifest.layers.map((l) => l.id));
    return this;
  },
  has(id) { return this.layerIds.has(id); },
  meta(id) { return this.manifest.layers.find((l) => l.id === id); },
  fieldMeta(id, key) { return this.meta(id)?.fields.find((f) => f.key === key); },
  // 中文显示名：layer.field（格字段）或 layer.level.field（县 / 市 / 省表字段）→ 「图层名 · 字段名」；查不到时返回 null
  labelOf(path) {
    const p = String(path).split('.'); const m = this.meta(p[0]); if (!m) return null;
    if (p.length === 2) { const f = m.fields.find((x) => x.key === p[1]) || m.tables.find((x) => x.key === p[0] + '.' + p[1]); return f ? f.label : null; }
    if (p.length === 3) { const t = m.tables.find((x) => x.level === p[1] && x.key === p[0] + '.' + p[2]); return t ? t.label : null; }
    return null;
  },
  // 把一段文字里的内部字段路径（economy.county.gdp2025、population.province 等）换成中文；内部路径不出现在界面正文里
  humanize(text) {
    const LV = { county: '县级', city: '市级', province: '省级', hex: '格' };
    return String(text ?? '')
      .replace(/\b([a-z_]+)\.(county|city|province|hex)\.([A-Za-z0-9_]+)\b/g, (s, l, lv, f) => this.labelOf(`${l}.${lv}.${f}`) || this.labelOf(`${l}.${f}`) || s)
      .replace(/\b([a-z_]+)\.(county|city|province)\b/g, (s, l, lv) => (this.meta(l) ? `${this.meta(l).title.replace(/（.*?）/g, '')}（${LV[lv]}）` : s))
      .replace(/\b([a-z_]+)\.([A-Za-z][A-Za-z0-9_]+)\b/g, (s, l, f) => (this.meta(l) ? this.labelOf(`${l}.${f}`) || s : s))
      .replace(/（?pipeline\/[\w.-]+\.mjs）?/g, '').replace(/sources\/\w+\.md/g, '百科「方法说明」');
  },
  async layer(id) { if (!this.has(id)) return null; if (!this.layers[id]) this.layers[id] = await j(`data/layers/${id}.json`); return this.layers[id]; },
  async loadTable() { if (!this.table) this.table = await j('data/table.json'); return this.table; },
  countyOfHex(i) { const ci = this.grid.county[i]; return ci >= 0 ? this.counties[ci] : null; },
  cityName(ad) { return this.grid.cities[ad]?.name || ''; },
  provName(ad) { return this.grid.provinces[ad]?.name || ''; },
  val(id, key, i) { const L = this.layers[id]; return L && L.hex[key] ? L.hex[key][i] : undefined; },
};
