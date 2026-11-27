// 维基百科表格通用解析：展开 rowspan/colspan，合并多行表头，识别表格所属年份。
import * as cheerio from 'cheerio';

export function cleanText(s) {
  return String(s || '').replace(/\[[^\]]*\]/g, '').replace(/[​ ]/g, ' ').replace(/\s+/g, ' ').trim();
}
export function num(s) {
  if (s == null) return null;
  const t = cleanText(s).replace(/[,，\s]/g, '').replace(/[−–—]/g, '-');
  const m = t.match(/^-?\d+(\.\d+)?/);
  return m ? +m[0] : null;
}

// 返回 [{year, heading, caption, header:[colHeader], rows:[[cellText]]}]
export function parseTables(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('table.wikitable').each((ti, t) => {
    const $t = $(t);
    // 年份：表格自身 caption > 之前最近的标题
    const caption = cleanText($t.find('caption').first().text());
    let heading = '';
    // 向上 / 向前找最近的 h2-h4
    let node = $t;
    for (let depth = 0; depth < 6 && !heading; depth++) {
      let prev = node.prev();
      while (prev.length && !heading) {
        if (prev.is('h2,h3,h4,h5') || prev.hasClass('mw-heading')) heading = cleanText(prev.text()).replace(/\[?编辑\]?$/, '');
        else {
          const h = prev.find('h2,h3,h4,h5').last();
          if (h.length) heading = cleanText(h.text());
        }
        prev = prev.prev();
      }
      node = node.parent();
      if (!node.length || node.is('body')) break;
    }
    // 展开单元格
    const grid = []; const isTh = [];
    $t.find('tr').each((ri, tr) => {
      // 跳过嵌套表格的行
      if ($(tr).closest('table')[0] !== t) return;
      const r = grid.length;
      grid[r] = grid[r] || []; isTh[r] = isTh[r] || [];
      let c = 0;
      $(tr).children('th,td').each((ci, cell) => {
        while (grid[r][c] !== undefined) c++;
        const $c = $(cell);
        $c.find('sup.reference, .reference, style, .sortkey, span[style*="display:none"]').remove();
        const txt = cleanText($c.text());
        const rs = Math.min(+($c.attr('rowspan') || 1) || 1, 500);
        const cs = Math.min(+($c.attr('colspan') || 1) || 1, 50);
        for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) {
          grid[r + dr] = grid[r + dr] || []; isTh[r + dr] = isTh[r + dr] || [];
          if (grid[r + dr][c + dc] === undefined) { grid[r + dr][c + dc] = txt; isTh[r + dr][c + dc] = cell.tagName === 'th'; }
        }
        c += cs;
      });
    });
    // 表头行：前若干行，整行都是 th，或没有任何可解析数字
    let nh = 0;
    while (nh < grid.length && nh < 4) {
      const row = grid[nh] || [];
      const allTh = row.every((x, k) => isTh[nh][k]);
      const nums = row.filter((x) => num(x) != null && !/年/.test(x)).length;
      if (allTh || nums === 0) nh++; else break;
    }
    const ncol = Math.max(0, ...grid.map((r) => (r || []).length));
    const header = [];
    for (let c = 0; c < ncol; c++) {
      const parts = [];
      for (let r = 0; r < nh; r++) { const v = (grid[r] || [])[c]; if (v && !parts.includes(v)) parts.push(v); }
      header.push(parts.join('|'));
    }
    const rows = grid.slice(nh).filter((r) => r && r.length);
    const ym = (heading + ' ' + caption).match(/(20\d\d)\s*年?/);
    out.push({ index: ti, year: ym ? +ym[1] : null, heading, caption, header, rows });
  });
  return out;
}
