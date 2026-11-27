// 核对脚本：检查「城市中心兜底」定位的点是否都落在陆地、且与所记县的城市一致（node pipeline/science-debug.mjs）
import fs from 'node:fs';
import { adminOf } from './science-geo.mjs';
const L = JSON.parse(fs.readFileSync('data/layers/science.json', 'utf8'));
const C = JSON.parse(fs.readFileSync('data/counties.json', 'utf8'));
const bad = [];
for (const p of L.points) {
  if (!/cityCentroid/.test(p.props.geo || '')) continue;
  const a = adminOf(p.lon, p.lat);
  const cty = p.props.county ? C.byAdcode?.[p.props.county]?.city : null;
  if (!a || (cty && a.city !== cty)) bad.push([p.kind, p.name, p.props.loc, a?.city, cty]);
}
console.log('centroid points outside own city', bad.length, bad.slice(0, 20));
