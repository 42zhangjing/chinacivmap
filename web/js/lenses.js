// 视角定义。compute(store) 返回 {color(i), legend, tooltip(i), overlays?}
import { makeScale, fmt, CAT_COLORS } from './scales.js';

const SEA = '#16324c', FOREIGN = '#23272b';
function baseFill(store, i) {
  const g = store.grid;
  if (g.county[i] >= 0) return null;
  const t = store.layers.terrain?.hex?.outside?.[i];
  return t === 'foreign' ? FOREIGN : SEA;
}

// 数值视角工厂
export function numericLens({ id, group, label, layer, field, palette = 'gold', scale = 'auto', unit, desc, domain, transform, isDefault }) {
  return {
    id, group, label, desc, layers: [layer], default: isDefault,
    available: function () { return this._store ? !!this._store.fieldMeta(layer, field) : true; },
    compute(store) {
      const L = store.layers[layer]; const raw = L.hex[field];
      const vals = transform ? raw.map((v, i) => transform(v, i, store)) : raw;
      const fm = store.fieldMeta(layer, field);
      const sc = makeScale(vals.filter((v, i) => store.grid.county[i] >= 0), { palette, scale, domain });
      return {
        values: vals, // 图例直方图 / 区间筛选用
        color: (i) => baseFill(store, i) || (vals[i] == null && [710000, 810000, 820000].includes(store.counties[store.grid.county[i]]?.prov) ? '#aab4bf' : sc.color(vals[i]) || '#2a2f36'),
        legend: { type: 'scale', scale: sc, unit: unit ?? fm?.unit },
        tooltip: (i) => (store.grid.county[i] >= 0 ? `${label}：<b>${fmt(vals[i], unit ?? fm?.unit)}</b>` : ''),
      };
    },
  };
}

const PROV_LENS = {
  id: 'admin', group: '基础', label: '行政区', desc: '省级行政区（相邻省份不同颜色）', layers: [], default: true,
  available: () => true,
  compute(store) {
    const g = store.grid;
    const provs = [...new Set(store.counties.map((c) => c.prov))].sort();
    const col = new Map(provs.map((p, k) => [p, CAT_COLORS[(k * 5) % CAT_COLORS.length]]));
    return {
      color: (i) => baseFill(store, i) || col.get(store.counties[g.county[i]].prov) + 'b0',
      legend: { type: 'cats', items: [] },
      tooltip: () => '',
    };
  },
};

export const LENSES = [PROV_LENS];

// 绑定 store（available 需要 manifest）
export function bindStore(store) { for (const L of LENSES) L._store = store; }
