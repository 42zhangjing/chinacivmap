// science 领域：从缓存的网页/接口里解析各类名单
import fs from 'node:fs';
import * as cheerio from 'cheerio';
import { rawPath } from './science-util.mjs';

const wikiHtml = (f) => JSON.parse(fs.readFileSync(rawPath(`wiki/${f}.json`), 'utf8')).parse.text['*'];
const clean = (s) => s.replace(/\[[^\]]*\]/g, '').replace(/（页面存档备份，存于互联网档案馆）/g, '').replace(/\s+/g, '').trim();

// ---------- 中科院院属单位（官网「机构设置」页，研究单位段：从「数学与系统科学研究院」到「中国科学技术大学」之前） ----------
export function casNames() {
  const $ = cheerio.load(fs.readFileSync(rawPath('cas_zz.html'), 'utf8'));
  const a = $('a').toArray().map((x) => $(x).text().trim().replace(/\s+/g, ''));
  const i = a.indexOf('数学与系统科学研究院'), j = a.indexOf('中国科学技术大学', i);
  const out = [];
  for (const t of a.slice(i, j)) {
    const n = t.replace(/^\*/, '');
    if (!n || out.includes(n)) continue;
    if (/分院$/.test(n)) continue;
    out.push(n);
  }
  return out;
}
export function casVariants(n) {
  const base = n.replace(/（.*?）/g, '');
  const v = [n, base];
  if (!base.startsWith('中国科学院')) v.push('中国科学院' + base);
  return [...new Set(v)];
}

// ---------- 985 / 211 / 双一流 ----------
export function set985() {
  const $ = cheerio.load(wikiHtml('985工程'));
  const t = $('table.wikitable').eq(0);
  const s = new Set();
  t.find('tr').slice(1).each((_, r) => { const c = $(r).find('td').first(); const n = clean(c.find('a').first().text() || c.text()); if (n) s.add(n); });
  return s;
}
export function set211() {
  const $ = cheerio.load(wikiHtml('211工程'));
  const t = $('table.wikitable').eq(0);
  const s = new Set();
  t.find('td a').each((_, a) => { const n = clean($(a).text()); if (/(大学|学院|研究院)(（.+）)?$/.test(n)) s.add(n); });
  return s;
}
// 第二轮双一流建设高校（教育部 2022-02，维基表格转录） → Map(name -> 建设学科数)
// 把含 rowspan/colspan 的表格展开成规整的二维文本数组（只取 td）
function expandTable($, t) {
  const grid = []; const carry = []; // carry[col] = {text, left}
  t.find('tr').each((ri, r) => {
    const tds = $(r).find('td').toArray();
    if (!tds.length) return;
    const row = []; let col = 0; let k = 0;
    while (k < tds.length || col < carry.length) {
      if (carry[col] && carry[col].left > 0) { row[col] = carry[col].text; carry[col].left--; col++; continue; }
      if (k >= tds.length) { col++; continue; }
      const c = $(tds[k++]); const txt = clean(c.text());
      const rs = +(c.attr('rowspan') || 1), cs = +(c.attr('colspan') || 1);
      for (let j = 0; j < cs; j++) { row[col] = txt; carry[col] = { text: txt, left: rs - 1 }; col++; }
    }
    grid.push(row);
  });
  return grid;
}
export function setDfc() {
  const $ = cheerio.load(wikiHtml('世界一流大学和一流学科'));
  const t = $('table.wikitable').eq(0);
  const m = new Map();
  // 表结构：学校 | 学科数（常 rowspan 跨多所学校） | 学科名称（也可能 rowspan）
  for (const row of expandTable($, t)) {
    const n = row[0] || ''; const k = parseInt(row[1] || '', 10);
    if (/(大学|学院|研究院)/.test(n)) m.set(n, Number.isFinite(k) ? k : null);
  }
  if (m.size !== 147) throw new Error(`双一流名单解析数量异常：${m.size}（应为 147）`);
  return m;
}

// ---------- 国家实验室（维基列表 表0） ----------
export function nationalLabs() {
  const $ = cheerio.load(wikiHtml('国家实验室列表'));
  const t = $('table.wikitable').eq(0);
  const out = [];
  t.find('tr').slice(1).each((_, r) => {
    const td = $(r).find('td'); if (td.length < 3) return;
    out.push({ name: clean(td.eq(0).text()), field: clean(td.eq(1).text()), loc: clean(td.eq(2).text()), year: clean(td.eq(3).text()) });
  });
  return out;
}

// ---------- 全国重点实验室（维基表0：名称|领域|依托单位|主管部门|第一依托单位所在地|代码） ----------
export function keyLabs() {
  const $ = cheerio.load(wikiHtml('全国重点实验室'));
  const t = $('table.wikitable').eq(0);
  const out = [];
  t.find('tr').slice(1).each((_, r) => {
    const td = $(r).find('td'); if (td.length < 5) return;
    const hostCell = td.eq(2);
    let hosts = hostCell.find('a').toArray().map((a) => clean($(a).text())).filter(Boolean);
    if (!hosts.length) {
      const h = hostCell.html() || '';
      hosts = h.split(/<br\s*\/?>|、/).map((x) => clean(cheerio.load(x).text())).filter(Boolean);
    }
    out.push({ name: clean(td.eq(0).text()), field: clean(td.eq(1).text()), hosts, dept: clean(td.eq(3).text()), loc: clean(td.eq(4).text()) });
  });
  return out;
}

// ---------- 软科 BCUR ----------（空串 = 未公布，记 null 而非 0）
const num = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
export function bcur(year = 2026) {
  const d = JSON.parse(fs.readFileSync(rawPath(`bcur_${year}.json`), 'utf8')).data;
  const ind = Object.fromEntries(d.inds.map((x) => [x.nameCn, x.code]));
  return d.rankings.map((r) => ({
    name: r.univNameCn, en: r.univNameEn, rank: r.ranking, score: r.score, tags: r.univTags, category: r.univCategory, province: r.province,
    research: num(r.indData[ind['科学研究']]),
    bigProjects: num(r.indData[ind['重大项目与成果']]),
    talent: num(r.indData[ind['高端人才']]),
  }));
}

// ---------- 国家统计局 R&D 分地区 ----------
export function nbsRdProvince() {
  const $ = cheerio.load(fs.readFileSync(rawPath('nbs_rd2025_bulletin.html'), 'utf8'));
  let out = null;
  $('table').each((_, t) => {
    if (out) return;
    const rows = $(t).find('tr').toArray().map((r) => $(r).find('td,th').toArray().map((c) => clean($(c).text())));
    if (rows[0] && rows[0][0] === '地区') out = rows.slice(1).filter((r) => r[0] !== '全国').map((r) => ({ prov: r[0], rd: +r[1], intensity: +r[2] }));
  });
  return out;
}

// ---------- 国家知识产权局 分地区表 ----------
export function cnipaTable(file) {
  const $ = cheerio.load(fs.readFileSync(rawPath(`cnipa/${file}.html`), 'utf8'));
  const rows = $('tr').toArray().map((r) => $(r).find('td,th').toArray().map((c) => clean($(c).text())));
  return rows.filter((r) => r.length >= 3 && /^[一-龥]+$/.test(r[0]) && /^[A-Za-z.()\s-]+$/.test(r[1]) && !/总计/.test(r[0]));
}
