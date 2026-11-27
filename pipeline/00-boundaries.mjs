// 下载阿里云 DataV 行政区划边界（省 → 地级 → 县级），存到 raw/boundaries/
// 来源: https://geo.datav.aliyun.com/areas_v3/bound/{adcode}_full.json
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('raw/boundaries');
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'https://geo.datav.aliyun.com/areas_v3/bound/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(name) {
  const file = path.join(OUT, name);
  if (fs.existsSync(file) && fs.statSync(file).size > 100) return JSON.parse(fs.readFileSync(file, 'utf8'));
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(BASE + name);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(res.status);
      const txt = await res.text();
      fs.writeFileSync(file, txt);
      await sleep(150);
      return JSON.parse(txt);
    } catch (e) {
      await sleep(1000 * (i + 1));
    }
  }
  throw new Error('failed ' + name);
}

const country = await get('100000_full.json');
let cities = 0, counties = 0;
for (const prov of country.features) {
  const pa = prov.properties.adcode;
  if (!pa || prov.properties.level !== 'province') continue;
  const pj = await get(`${pa}_full.json`);
  if (!pj) continue;
  for (const c of pj.features) {
    const ca = c.properties.adcode;
    cities++;
    // 直辖市/省直辖县/东莞中山等不设区市：这一层已经是县级或没有下级
    if (c.properties.level === 'district' || !c.properties.childrenNum) continue;
    const cj = await get(`${ca}_full.json`);
    if (cj) counties += cj.features.length;
  }
  console.log(prov.properties.name, 'done');
}
console.log({ cities, counties });
