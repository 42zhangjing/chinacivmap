import fs from 'node:fs';
const L = JSON.parse(fs.readFileSync('data/layers/census.json', 'utf8'));
const C = JSON.parse(fs.readFileSync('data/counties.json', 'utf8'));
const keys = process.argv[3].split(',');
const lv = process.argv[2];
for (const ad of process.argv.slice(4)) {
  const name = lv === 'county' ? C.byAdcode[ad]?.name : lv === 'city' ? C.cities[ad]?.name : ad;
  console.log(ad, name, keys.map((k) => k + '=' + JSON.stringify(L[lv][k]?.values[ad])).join(' '));
}
