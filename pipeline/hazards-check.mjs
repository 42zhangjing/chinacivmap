// 抽查 hazards 图层的几个典型地点（node pipeline/hazards-check.mjs）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, hexOfLonLat } from '../lib/grid.mjs';
const L = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/layers/hazards.json'), 'utf8'));
const places = { 上海: [121.47, 31.23], 深圳: [114.06, 22.54], 北京: [116.40, 39.90], 广州: [113.26, 23.13], 海口: [110.35, 20.02], 湛江: [110.36, 21.27], 福州: [119.30, 26.08], 汶川映秀: [103.49, 31.06], 西昌: [102.26, 27.89], 拉萨: [91.13, 29.65], 改则: [84.06, 32.30], 吐鲁番: [89.19, 42.95], 漠河: [122.54, 52.97], 哈尔滨: [126.63, 45.75], 武汉: [114.30, 30.59], 郑州: [113.62, 34.75], 石家庄: [114.51, 38.04], 乌鲁木齐: [87.62, 43.83], 唐山: [118.18, 39.63], 成都: [104.07, 30.67], 昆明: [102.83, 24.88], 三亚: [109.51, 18.25], 和田: [79.92, 37.11], 台北: [121.56, 25.04] };
const keys = (process.argv[2] || 'tAnn,tJan,tJul,precip,koppen,eqMaxMag,eqCount50,tcPasses,tcMaxWind,floodFrac100,pm25_2021,pm25_2013,landslideSusc,riskMain,riskTotal').split(',');
console.log(['地点', ...keys].join('\t'));
for (const [n, [lon, lat]] of Object.entries(places)) { const i = hexOfLonLat(lon, lat); console.log([n, ...keys.map((k) => L.hex[k] ? L.hex[k].values[i] : '-')].join('\t')); }
const sz = Object.entries(L.hex).map(([k, v]) => [k, JSON.stringify(v.values).length]).sort((a, b) => b[1] - a[1]);
console.log(sz.map(([k, s]) => k + ':' + (s / 1e3).toFixed(0) + 'k').join(' '));
for (const t of ['county', 'city', 'province', 'points']) console.log(t, (JSON.stringify(L[t]).length / 1e3).toFixed(0) + 'k');
