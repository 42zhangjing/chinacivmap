// 农业领域：下载并缓存原始数据到 raw/agriculture/
// 用法: node pipeline/agriculture-fetch.mjs   （已存在的文件不会重复下载）
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/grid.mjs';

const RAW = path.join(ROOT, 'raw/agriculture');
fs.mkdirSync(path.join(RAW, 'gaez'), { recursive: true });
fs.mkdirSync(path.join(RAW, 'glw4'), { recursive: true });
fs.mkdirSync(path.join(RAW, 'nbs'), { recursive: true });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function download(url, file, { minBytes = 1000, tries = 4, ua = UA, backoff = 2000 } = {}) {
  if (fs.existsSync(file) && fs.statSync(file).size >= minBytes) return false;
  for (let k = 0; k < tries; k++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': ua }, redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < minBytes) throw new Error('too small ' + buf.length);
      fs.writeFileSync(file, buf);
      console.log('ok', path.basename(file), (buf.length / 1e6).toFixed(2) + 'MB');
      await sleep(800);
      return true;
    } catch (e) {
      console.warn('retry', k, url, e.message);
      await sleep(backoff * (k + 1));
    }
  }
  console.error('FAILED', url);
  return false;
}

// 1) FAO GAEZ v4 主题 6「实际产量与产出」2010（基于 SPAM 2010 的 5′ 栅格）
//    清单来自 ArcGIS ImageServer 目录（gaez-services.fao.org/server/rest/services/res06/ImageServer/query）
export const GAEZ_CROPS = {
  rcw: '稻谷', whe: '小麦', mze: '玉米', soy: '大豆', cot: '棉花', cc2: '茶等饮料作物', suc: '甘蔗', sub: '甜菜',
  frt: '水果坚果', veg: '蔬菜', rt1: '马铃薯甘薯', rt2: '木薯', rsd: '油菜籽', grd: '花生', tob: '烟叶', brl: '大麦',
  mlt: '谷子', srg: '高粱', ban: '香蕉', oce: '其他谷物', pls: '豆类', sfl: '向日葵', fdd: '饲料作物', nes: '其他作物',
};
export const GAEZ_BASE = 'https://s3.eu-west-1.amazonaws.com/data.gaezdev.aws.fao.org/res06/T/2010/';

// 2) FAO GLW4 2015 牲畜分布（Harvard Dataverse，CC0），5_xx_2015_Da.tif = 每格头数（分区密度法）
export const GLW4 = {
  cattle: { doi: 'doi:10.7910/DVN/LHBICE', id: 6769711, file: '5_Ct_2015_Da.tif', label: '牛' },
  sheep: { doi: 'doi:10.7910/DVN/VZOYHM', id: 6769626, file: '5_Sh_2015_Da.tif', label: '绵羊' },
  goats: { doi: 'doi:10.7910/DVN/YYG6ET', id: 6769696, file: '5_Gt_2015_Da.tif', label: '山羊' },
  pigs: { doi: 'doi:10.7910/DVN/CIVCPB', id: 6769654, file: '5_Pg_2015_Da.tif', label: '猪' },
  chickens: { doi: 'doi:10.7910/DVN/SXHLF3', id: 6786792, file: '5_Ch_2015_Da.tif', label: '鸡' },
  ducks: { doi: 'doi:10.7910/DVN/S9ONXV', id: 6769700, file: '5_Dk_2015_Da.tif', label: '鸭' },
  buffaloes: { doi: 'doi:10.7910/DVN/I1WCAB', id: 6770179, file: '5_Bf_2015_Da.tif', label: '水牛' },
  horses: { doi: 'doi:10.7910/DVN/JJGCTX', id: 6769681, file: '5_Ho_2015_Da.tif', label: '马' },
};

// 3) 国家统计局公告（省级）
export const NBS_PAGES = {
  grain2025: 'https://www.stats.gov.cn/sj/zxfb/202512/t20251212_1962049.html',
  cotton2025: 'https://www.stats.gov.cn/sj/zxfb/202512/t20251226_1962156.html',
  summer2025: 'https://www.stats.gov.cn/sj/zxfb/202507/t20250710_1960379.html',
  communique2025: 'https://www.stats.gov.cn/sj/zxfb/202602/t20260228_1962662.html',
};

async function main() {
  for (const code of Object.keys(GAEZ_CROPS)) {
    for (const v of ['prd', 'har']) {
      await download(GAEZ_BASE + `${code}_2010_${v}.tif`, path.join(RAW, 'gaez', `${code}_2010_${v}.tif`));
    }
  }
  // 全部主要作物产值（1000 GK$，2004–06 国际元）
  await download('https://s3.eu-west-1.amazonaws.com/data.gaezdev.aws.fao.org/res06/V/2010/all_2010_val.tif', path.join(RAW, 'gaez', 'all_2010_val.tif'));
  for (const [k, g] of Object.entries(GLW4)) {
    await download(`https://dataverse.harvard.edu/api/access/datafile/${g.id}`, path.join(RAW, 'glw4', g.file), { minBytes: 100000 });
  }
  for (const [k, u] of Object.entries(NBS_PAGES)) await download(u, path.join(RAW, 'nbs', k + '.html'));
  // 4) 维基百科「中国十大名茶」wikitext（名茶产地人工名单的校验来源）
  fs.mkdirSync(path.join(RAW, 'tea'), { recursive: true });
  await download('https://zh.wikipedia.org/w/api.php?action=parse&page=%E4%B8%AD%E5%9B%BD%E5%8D%81%E5%A4%A7%E5%90%8D%E8%8C%B6&prop=wikitext&format=json&formatversion=2&variant=zh-cn', path.join(RAW, 'tea', 'wiki_top10tea.json'));
  // 4b) 每个名茶条目自身的 wikitext（用来核对名单里写的产地县确实出现在该条目中）
  for (const t of FAMOUS_TEA_PAGES) {
    await download(`https://zh.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(t)}&prop=wikitext&format=json&formatversion=2&variant=zh-cn&redirects=1`, path.join(RAW, 'tea', `wiki_${t}.json`), { minBytes: 200, ua: 'chinaciv-research/0.1', backoff: 15000 });
    await sleep(4000);
  }
  // 5) 省级统计公报：见 pipeline/agriculture-bulletins.mjs（discover / 下载）
  // 6) Natural Earth 10m 国家边界（事实控制线版本），用于剔除栅格中落在邻国境内的子像元
  fs.mkdirSync(path.join(RAW, 'ne'), { recursive: true });
  const neZip = path.join(RAW, 'ne', 'ne_10m_admin_0_countries.zip');
  const terrainCopy = path.join(ROOT, 'raw/terrain/ne/ne_10m_admin_0_countries.zip');
  if (!fs.existsSync(neZip) && fs.existsSync(terrainCopy)) fs.copyFileSync(terrainCopy, neZip); // 同一文件，复用地形领域的缓存
  await download(NE_ADMIN0_URL, neZip, { minBytes: 1e6 });
}
export const NE_ADMIN0_URL = 'https://naciscdn.org/naturalearth/10m/cultural/ne_10m_admin_0_countries.zip';
export const FAMOUS_TEA_PAGES = ['西湖龙井', '碧螺春', '信阳毛尖', '都匀毛尖', '黄山毛峰', '六安瓜片', '君山银针', '铁观音', '武夷岩茶', '祁门红茶', '太平猴魁', '黑茶', '蒙山茶', '庐山云雾', '普洱茶'];
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('agriculture-fetch.mjs')) main();
