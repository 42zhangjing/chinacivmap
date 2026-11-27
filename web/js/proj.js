// 与 lib/grid.mjs 相同的 Albers 等积圆锥投影（d3.geoConicEqualArea parallels[25,47] rotate[-105,0]，球半径 R）
// 输出米，y 轴向下（与 d3 一致）。
const R = 6371008.8, D = Math.PI / 180;
const p0 = 25 * D, p1 = 47 * D;
const n = (Math.sin(p0) + Math.sin(p1)) / 2;
const Cc = 1 + Math.sin(p0) * (2 * n - Math.sin(p0));
const r0 = Math.sqrt(Cc) / n;
export function project(lon, lat) {
  const l = ((lon - 105 + 540) % 360 - 180) * D;
  const r = Math.sqrt(Cc - 2 * n * Math.sin(lat * D)) / n;
  return [R * r * Math.sin(n * l), -R * (r0 - r * Math.cos(n * l))];
}
export function unproject(x, y) {
  const xx = x / R, yy = r0 + y / R;
  const r = Math.hypot(xx, yy);
  const l = Math.atan2(xx, yy) / n;
  const lat = Math.asin((Cc - (r * n) ** 2) / (2 * n)) / D;
  return [l / D + 105, lat];
}
