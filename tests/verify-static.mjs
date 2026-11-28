// 轻量静态校验与纯逻辑回归脚本（零外部依赖，秒级运行）
// 用法：npm test  或  node tests/verify-static.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const JS_DIR = path.join(WEB, 'js');
const CSS_DIR = path.join(WEB, 'css');

const results = [];
async function check(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    results.push({ ok: true, name, ms: Math.round(performance.now() - t0) });
    console.log(`  ✓ ${name} (${Math.round(performance.now() - t0)} ms)`);
  } catch (err) {
    results.push({ ok: false, name, err });
    console.error(`  ✗ ${name}\n    ${err?.stack || err}`);
  }
}

console.log('▶ chinacivmap 静态与逻辑回归测试');

// 1. JS 语法全量检查
await check('全部前端与脚本 JS/MJS 语法检查 (node --check)', () => {
  const files = [
    path.join(ROOT, 'serve.mjs'),
    ...fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).map((f) => path.join(JS_DIR, f)),
    ...fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.mjs')).map((f) => path.join(ROOT, 'tests', f)),
  ];
  for (const f of files) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  }
  assert.ok(files.length >= 20, `预期至少 20 个 JS 文件，实际 ${files.length}`);
});

// 2. main.js 模块清单、ES import 路径与 CSS 引用完整性
await check('main.js MODULES 清单、相对 import 与 CSS 引用存在性', () => {
  const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf8');
  const m = mainSrc.match(/const\s+MODULES\s*=\s*\[([^\]]+)\]/);
  assert.ok(m, '未在 main.js 中找到 MODULES 数组');
  const mods = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.ok(mods.length >= 20, `MODULES 数量异常：${mods.length}`);
  const required = ['tiles', 'atmosphere', 'settler', 'corridor', 'atlas', 'sandbox', 'daily', 'toolbar', 'urlstate'];
  for (const r of required) assert.ok(mods.includes(r), `MODULES 缺少核心模块：${r}`);
  // 模块加载顺序关键依赖约束
  assert.ok(mods.indexOf('overlays') < mods.indexOf('atmosphere') && mods.indexOf('atmosphere') < mods.indexOf('banners'), 'atmosphere 必须位于 overlays 之后、banners 之前');
  assert.ok(mods.indexOf('corridor') < mods.indexOf('atlas') && mods.indexOf('atlas') < mods.indexOf('advisors'), 'atlas 必须位于 corridor 之后、advisors 之前');
  assert.ok(mods.indexOf('settler') < mods.indexOf('daily') && mods.indexOf('settler') < mods.indexOf('toolbar'), 'settler 必须位于 daily 与 toolbar 之前');

  for (const name of mods) {
    const p = path.join(JS_DIR, `${name}.js`);
    assert.ok(fs.existsSync(p), `模块文件缺失：web/js/${name}.js`);
  }

  // 检查 web/js/*.js 的全部相对 import 与动态引入的 css/*.css
  for (const f of fs.readdirSync(JS_DIR).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(JS_DIR, f), 'utf8');
    for (const im of src.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(JS_DIR, im[1].split(/[?#]/)[0]);
      assert.ok(fs.existsSync(target), `${f} 引用了不存在的模块：${im[1]}`);
    }
    for (const css of src.matchAll(/href\s*=\s*['"](css\/[^'"]+\.css)['"]/g)) {
      assert.ok(fs.existsSync(path.join(WEB, css[1])), `${f} 引用了不存在的样式：web/${css[1]}`);
    }
  }

  // 检查 index.html 引用的静态资源
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  for (const ref of html.matchAll(/(?:href|src)="((?!https?:|data:)[^"]+)"/g)) {
    const cleanPath = ref[1].split(/[?#]/)[0];
    assert.ok(fs.existsSync(path.join(WEB, cleanPath)), `index.html 引用了不存在的文件：web/${cleanPath}`);
  }
  assert.ok(fs.readdirSync(CSS_DIR).length >= 10, 'web/css 样式文件数异常');
});

// 3. 数据目录契约校验
await check('web/data 清单与核心数据文件完整性', () => {
  const manifestPath = path.join(WEB, 'data', 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), '缺少 web/data/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.ok(Array.isArray(manifest.layers) && manifest.layers.length >= 10, 'manifest.layers 异常');
  for (const f of ['grid.json', 'sources.json', 'table.json']) {
    assert.ok(fs.existsSync(path.join(WEB, 'data', f)), `缺少核心数据文件：web/data/${f}`);
  }
  for (const l of manifest.layers) {
    const lp = path.join(WEB, 'data', l.file || `layers/${l.id}.json`);
    assert.ok(fs.existsSync(lp), `manifest 声明的图层文件缺失：${lp}`);
  }
});

// 4. Albers 投影与反投影闭环精度校验
await check('proj.js 投影与反投影闭环精度 (< 0.01°)', async () => {
  const { project, unproject } = await import(new URL('../web/js/proj.js', import.meta.url));
  const cities = [
    ['北京', 116.407, 39.904],
    ['上海', 121.474, 31.230],
    ['拉萨', 91.117, 29.647],
    ['乌鲁木齐', 87.617, 43.825],
    ['海口', 110.331, 20.032],
    ['哈尔滨', 126.642, 45.757],
  ];
  for (const [name, lon, lat] of cities) {
    const [x, y] = project(lon, lat);
    assert.ok(Number.isFinite(x) && Number.isFinite(y), `${name} 投影结果非法`);
    const [lon2, lat2] = unproject(x, y);
    assert.ok(Math.abs(lon2 - lon) < 0.01 && Math.abs(lat2 - lat) < 0.01, `${name} 反投影误差过大：(${lon2}, ${lat2}) vs (${lon}, ${lat})`);
  }
});

// 5. 六维文明雷达图纯函数校验
await check('radar.js renderRadarSvg 正常/边界输入与输出洁净度', async () => {
  const { renderRadarSvg } = await import(new URL('../web/js/radar.js', import.meta.url));
  const svg1 = renderRadarSvg([
    { label: '食物', icon: '🌾', ratio: 0.15, color: '#7fbf3f' },
    { label: '生产力', icon: '⚙️', ratio: 1.85, color: '#d9823b' },
    { label: '金币', icon: '💰', ratio: 2.95, color: '#f2c94c' },
    { label: '科技', icon: '🔬', ratio: 3.4, color: '#4fa3e0' },
    { label: '文化', icon: '🎭', ratio: 2.1, color: '#b07ce0' },
    { label: '收入', icon: '💴', ratio: 2.2, color: '#60c8b0' },
  ], { title: '上海市 · 人均六维画像' });
  assert.ok(svg1.includes('<svg') && svg1.includes('civ-radar-svg'), '未生成预期 SVG 结构');
  assert.ok(!/NaN|undefined|Infinity/.test(svg1), '雷达图 SVG 含 NaN / undefined / Infinity');

  // 边界情况：空值与极值
  const svg2 = renderRadarSvg([
    { label: '食物', icon: '🌾', ratio: 0, color: '#7fbf3f' },
    { label: '金币', icon: '💰', ratio: null, color: '#f2c94c' },
    { label: '科技', icon: '🔬', ratio: 100, color: '#4fa3e0' },
    { label: '文化', icon: '🎭', ratio: 0.001, color: '#b07ce0' },
  ]);
  assert.ok(svg2.includes('<svg') && !/NaN|undefined|Infinity/.test(svg2), '边界输入导致雷达图出现非法数值');
});

// 6. 选址分级函数 & 模板防低级拼写校验
await check('settler.js 分级全区间与模板健壮性检查', async () => {
  const { gradeOf } = await import(new URL('../web/js/settler.js', import.meta.url));
  for (let s = 0; s <= 100; s += 5) {
    const g = gradeOf(s);
    assert.ok(['S', 'A', 'B', 'C', 'D'].includes(g.code) && g.label && g.col, `分数 ${s} 的分级异常`);
  }
  assert.equal(gradeOf(90).code, 'S');
  assert.equal(gradeOf(20).code, 'D');

  // 扫描所有新模块源码，防范类似 `${esc.xxx}` 的函数属性误写
  for (const f of ['atmosphere.js', 'settler.js', 'corridor.js', 'sandbox.js', 'atlas.js', 'daily.js', 'radar.js']) {
    const src = fs.readFileSync(path.join(JS_DIR, f), 'utf8');
    assert.ok(!/\$\{\s*esc\./.test(src), `${f} 存在疑似拼写错误 \${esc.xxx}`);
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\n静态回归汇总：${results.length - failed.length} / ${results.length} 通过`);
if (failed.length) process.exit(1);
