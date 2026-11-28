// 真实浏览器端到端冒烟回归脚本（使用 ego-browser Chromium + 临时本地 serve.mjs）
// 用法：npm run verify:e2e  或  node tests/verify-e2e.mjs
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.on('error', rej);
  });
}

async function waitServer(url, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* 等待就绪 */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`本地服务启动超时：${url}`);
}

const hasEgo = spawnSync('which', ['ego-browser'], { encoding: 'utf8' }).status === 0;
if (!hasEgo) {
  console.error('✗ 未检测到 ego-browser CLI，跳过端到端浏览器回归（可先运行 npm test 执行静态与逻辑检查）。');
  process.exit(1);
}

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}/`;
console.log(`▶ 启动临时静态服务 ${baseUrl} 并运行端到端浏览器回归…`);

const srv = spawn(process.execPath, [path.join(ROOT, 'serve.mjs'), String(port)], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});

const browserScript = `
const URL = ${JSON.stringify(baseUrl)};
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT_FAIL: ' + msg); };
const task = await taskSpace("chinacivmap E2E verify");
let err = null;
try {
  const page = task.page("p1");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: \`
      window.__e2eErrs = [];
      window.__e2eWarns = [];
      window.addEventListener('error', (e) => window.__e2eErrs.push('ERR: ' + e.message));
      window.addEventListener('unhandledrejection', (e) => window.__e2eErrs.push('REJ: ' + (e.reason?.message || String(e.reason))));
      const oe = console.error; console.error = (...a) => { window.__e2eErrs.push('CE: ' + a.map(String).join(' ')); oe.apply(console, a); };
      const ow = console.warn; console.warn = (...a) => { window.__e2eWarns.push('CW: ' + a.map(String).join(' ')); ow.apply(console, a); };
    \`
  });

  await page.goto(URL);
  await page.waitForFunction(() => !!window.__app && document.getElementById("loading")?.classList.contains("hidden"), undefined, { timeout: 20000 });
  await page.evaluate(() => { document.querySelector("#help-splash .hs-go")?.click(); });
  await page.waitForTimeout(500);

  // 1. 模块与核心视角注册
  const boot = await page.evaluate(() => ({
    mods: Object.keys(window.__app.mods),
    hasSettler: window.__app.LENSES.some((l) => l.id === "sim:settler"),
    hasHsr: window.__app.LENSES.some((l) => l.id === "eco:hsrtime"),
    theme: window.__app.tiles?.theme,
    motion: window.__app.atmosphere?.motion,
  }));
  assert(boot.mods.length >= 20, "加载模块数不足: " + boot.mods.length);
  assert(boot.hasSettler && boot.hasHsr, "缺少 sim:settler 或 eco:hsrtime 视角");
  assert(boot.theme === "day", "默认主题应为 day，实际: " + boot.theme);
  assert(typeof boot.motion === "boolean", "motion 状态缺失");

  // 2. 三档常见桌面分辨率顶栏 0 溢出
  for (const [w, h] of [[1920, 1000], [1440, 900], [1280, 800]]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await page.waitForTimeout(180);
    const ov = await page.evaluate(() => {
      const tb = document.querySelector(".tb-scroll");
      return tb.scrollWidth - tb.clientWidth;
    });
    assert(ov <= 0, \`桌面宽度 \${w}px 顶栏溢出 \${ov}px\`);
  }
  await page.cdp("Emulation.clearDeviceMetricsOverride");
  await page.waitForTimeout(200);

  // 3. 三套主题切换、快捷键 T / M 与 URL 参数序列化
  const thRes = await page.evaluate(() => {
    const app = window.__app;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", bubbles: true }));
    const t1 = app.tiles.theme;
    const h1 = app.urlState.serialize();
    app.tiles.setTheme("parchment");
    const t2 = app.tiles.theme;
    const h2 = app.urlState.serialize();
    app.tiles.setTheme("day");
    const m0 = app.atmosphere.motion;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM", bubbles: true }));
    const m1 = app.atmosphere.motion;
    app.atmosphere.setMotion(m0);
    return { t1, h1, t2, h2, m0, m1 };
  });
  assert(thRes.t1 === "night" && thRes.h1.includes("theme=night"), "夜色主题或 URL 序列化失败");
  assert(thRes.t2 === "parchment" && thRes.h2.includes("theme=parchment"), "古舆主题或 URL 序列化失败");
  assert(thRes.m0 !== thRes.m1, "快捷键 M 切换动效失败");

  // 4. 选址透镜 + 城市/省雷达图 + 格子选址分析卡
  const viewRes = await page.evaluate(async () => {
    const app = window.__app;
    await app.setLens(app.LENSES.find((l) => l.id === "sim:settler"));
    const lensOk = app.state.lens?.id === "sim:settler";
    await app.setLens(app.LENSES.find((l) => l.default));

    app.openCity?.(310000);
    await new Promise((r) => setTimeout(r, 350));
    const cityRadar = document.querySelector(".civ-radar-svg")?.outerHTML || "";
    app.closeCity?.(); app.closeModal?.();

    app.openProvince?.(510000);
    await new Promise((r) => setTimeout(r, 200));
    const provRadar = document.querySelector(".civ-radar-svg")?.outerHTML || "";
    app.closeProvince?.();

    const wh = app.store.hexesOfCity.get(420100)?.[0];
    app.showHexPanel(wh);
    const stBox = document.querySelector(".st-box")?.textContent || "";
    app.closePanel();
    return { lensOk, cityRadarOk: cityRadar.includes("<polygon") && !/NaN|undefined/.test(cityRadar), provRadarOk: provRadar.includes("<polygon") && !/NaN|undefined/.test(provRadar), stOk: stBox.includes("选址评估") && !stBox.includes("undefined") };
  });
  assert(viewRes.lensOk && viewRes.cityRadarOk && viewRes.provRadarOk && viewRes.stOk, "视角/雷达图/选址卡校验失败: " + JSON.stringify(viewRes));

  // 5. 千里纵览
  await page.evaluate(() => { window.__app.openCorridor?.(); });
  await page.waitForTimeout(450);
  const corrTxt = await page.evaluate(() => document.querySelector("#corridor .cr-stats")?.textContent || "");
  assert(corrTxt.includes("拉萨") && corrTxt.includes("上海") && !/NaN|undefined/.test(corrTxt), "千里纵览统计异常: " + corrTxt);

  // 6. 治国沙盘（剧本选单 -> 开局 -> 落子 -> 推演 -> 退出）
  await page.evaluate(() => { window.__app.openSandbox?.(); });
  await page.waitForTimeout(350);
  const pickTxt = await page.evaluate(() => document.getElementById("sandbox")?.textContent || "");
  assert(pickTxt.includes("胡焕庸线之问") && !pickTxt.includes("undefined"), "治国沙盘剧本选单异常");
  await page.click('#sandbox button[data-start="west"]');
  await page.waitForTimeout(600);
  const sbRes = await page.evaluate(() => {
    const app = window.__app;
    document.querySelector('#sandbox button[data-proj="solar"]')?.click();
    const h = [...(app.map.highlight || [])][0];
    if (h != null) for (const fn of app.onHexClick) if (fn(h)) break;
    document.querySelector('#sandbox button[data-act="step"]')?.click();
    const txt = document.getElementById("sandbox")?.textContent || "";
    app.closeSandbox?.();
    return { hasYear2026: txt.includes("2026"), hasUndef: txt.includes("undefined") };
  });
  assert(sbRes.hasYear2026 && !sbRes.hasUndef, "治国沙盘推进回合异常: " + JSON.stringify(sbRes));

  // 7. 沉浸地图玩法（每日猜格 / 地图盲猜 / 巅峰对决 / 选址大师 / 图鉴）+ 顾问团
  await page.evaluate(() => { window.__app.openGame?.("geo"); });
  await page.waitForTimeout(550);
  const gameRes = await page.evaluate(async () => {
    const app = window.__app;
    const nj = app.store.hexesOfCity.get(320100)?.[0];
    if (nj != null) for (const fn of app.onHexClick) if (fn(nj)) break;
    document.querySelector("#game-dock .gm-geo-lock")?.click();
    const geoTxt = document.querySelector("#game-dock .gm-result")?.textContent || "";

    document.querySelector('#game-dock button[data-tab="duel"]')?.click();
    const duelTxt = document.querySelector("#game-dock .gm-pane")?.textContent || "";

    document.querySelector('#game-dock button[data-tab="settler"]')?.click();
    const sh = [...(app.map.highlight || [])][0];
    if (sh != null) for (const fn of app.onHexClick) if (fn(sh)) break;
    document.querySelector("#game-dock .gm-set-lock")?.click();
    const setTxt = document.querySelector("#game-dock .gm-result")?.textContent || "";

    document.querySelector('#game-dock button[data-tab="atlas"]')?.click();
    const atlasTxt = document.querySelector("#game-dock .gm-pane")?.textContent || "";
    app.closeGame?.();

    await app.openAdvisors?.();
    await new Promise((r) => setTimeout(r, 260));
    const advTxt = document.getElementById("advisors")?.textContent || "";
    app.closeAdvisors?.();
    return {
      geoOk: geoTxt.includes("误差") && !geoTxt.includes("NaN"),
      duelOk: duelTxt.includes("VS") && !duelTxt.includes("undefined"),
      setOk: setTxt.includes("理论最优格") && !setTxt.includes("NaN"),
      atlasOk: atlasTxt.includes("荣誉勋章") && atlasTxt.includes("九州足迹"),
      advOk: advTxt.includes("图鉴"),
    };
  });
  assert(gameRes.geoOk && gameRes.duelOk && gameRes.setOk && gameRes.atlasOk && gameRes.advOk, "玩法或顾问团校验失败: " + JSON.stringify(gameRes));

  // 8. PNG 导出与控制台零报错校验
  const tail = await page.evaluate(async () => {
    const blob = await window.__app.exportImage();
    return { pngBytes: blob?.size || 0, pngType: blob?.type, errs: window.__e2eErrs, warns: window.__e2eWarns };
  });
  assert(tail.pngType === "image/png" && tail.pngBytes > 100000, "PNG 导出异常: " + JSON.stringify(tail));
  assert(tail.errs.length === 0, "页面控制台出现报错: " + JSON.stringify(tail.errs));
  assert(tail.warns.length === 0, "页面控制台出现警告: " + JSON.stringify(tail.warns));

  console.log(JSON.stringify({ ok: true, mods: boot.mods.length, pngBytes: tail.pngBytes }, null, 2));
} catch (e) {
  err = e;
} finally {
  try { await task.finish({ keep: [] }); } catch { /* ignore */ }
}
if (err) throw err;
`;

try {
  await waitServer(baseUrl);
  const run = spawnSync('ego-browser', ['nodejs'], {
    input: browserScript,
    encoding: 'utf8',
    timeout: 90_000,
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.status !== 0) {
    console.error(`✗ 端到端回归失败（exit ${run.status}）`);
    process.exit(run.status || 1);
  }
  console.log('✓ 端到端浏览器回归全部通过');
} finally {
  srv.kill('SIGTERM');
}
