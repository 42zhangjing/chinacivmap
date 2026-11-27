// 解析 raw/economy/y2025/gotohui/ 下缓存的聚汇数据排行榜页面（只读缓存，不联网）
// 每页一张 <tbody>：每行 = 排名 / 地区（region-link → gdp.gotohui.com/data-<id>）/ 数值 / [年份] / 同比
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

export const GH_DIR = path.join(ROOT, 'raw/economy/y2025/gotohui');
export const GH_MANIFEST = path.join(ROOT, 'raw/economy/y2025/manifest.json');
export const ghFile = (p) => path.join(GH_DIR, p.replace(/^\//, '').replace(/[\\/:*?"<>|]/g, '_') + '.html');
// gotohui 的省级 id（gdp.gotohui.com/data-<id>）
export const GH_PROV = { 1: '北京', 2: '浙江', 3: '上海', 4: '天津', 6: '重庆', 7: '广东', 8: '福建', 9: '江苏', 10: '安徽', 11: '广西', 12: '海南', 13: '贵州', 14: '河南', 15: '河北', 16: '黑龙江', 17: '湖北', 18: '湖南', 19: '吉林', 20: '江西', 21: '辽宁', 22: '内蒙古', 23: '宁夏', 24: '青海', 25: '山东', 26: '山西', 27: '陕西', 28: '云南', 29: '四川', 30: '甘肃', 31: '新疆', 32: '西藏' };
export const GH_MUNI = ['1', '3', '4', '6'];
export const GH_HAINAN = '12'; // 海南：市县排行在 /ranking/gdp/county/12
export const ghUrl = (p) => 'https://www.gotohui.com' + p;

// 返回 [{id, name, value, year|null, yoy|null}]；文件不存在返回 null
export function ghRows(p) {
  const f = ghFile(p);
  if (!fs.existsSync(f)) return null;
  const html = fs.readFileSync(f, 'utf8');
  const i = html.indexOf('<tbody'); if (i < 0) return [];
  const body = html.slice(i, html.indexOf('</tbody>', i));
  const out = [];
  for (const m of body.matchAll(/<tr[\s\S]*?<\/tr>/g)) {
    const tr = m[0];
    const a = tr.match(/data-(\d+)"\s+class="region-link"[^>]*>\s*([^<]+?)\s*</); if (!a) continue;
    const v = tr.match(/<td class="text-end">\s*(-?[\d.]+)\s*</); if (!v) continue;
    const y = tr.match(/class="ranking-year">\s*(20\d\d)\s*</);
    const g = tr.match(/ranking-trend[^>]*>\s*([+-]?[\d.]+)%/);
    out.push({ id: a[1], name: a[2].trim(), value: +v[1], year: y ? +y[1] : null, yoy: g ? +g[1] : null });
  }
  return out;
}
