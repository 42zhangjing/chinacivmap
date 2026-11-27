// 简易 wikitable 解析器：支持 ! / | 单元格、|| 与 !! 行内分隔、rowspan / colspan 展开。
// 返回 [{ start, end, headers: [string], rows: [[{raw, header}]] }]，raw 为单元格原始 wikitext。

function splitInline(line, sepChar) {
  // 按 "||" 或 "!!" 切分，但忽略 [[...]] 与 {{...}} 内部
  const sep = sepChar + sepChar;
  const out = []; let depthL = 0, depthT = 0, cur = '';
  for (let i = 0; i < line.length; i++) {
    const two = line.slice(i, i + 2);
    if (two === '[[') { depthL++; cur += two; i++; continue; }
    if (two === ']]') { depthL = Math.max(0, depthL - 1); cur += two; i++; continue; }
    if (two === '{{') { depthT++; cur += two; i++; continue; }
    if (two === '}}') { depthT = Math.max(0, depthT - 1); cur += two; i++; continue; }
    if (two === sep && depthL === 0 && depthT === 0) { out.push(cur); cur = ''; i++; continue; }
    cur += line[i];
  }
  out.push(cur);
  return out;
}

function parseCell(txt) {
  // 去掉属性部分：attr="x" ... | content
  let attrs = '', content = txt;
  let depthL = 0, depthT = 0;
  for (let i = 0; i < txt.length; i++) {
    const two = txt.slice(i, i + 2);
    if (two === '[[') { depthL++; i++; continue; }
    if (two === ']]') { depthL--; i++; continue; }
    if (two === '{{') { depthT++; i++; continue; }
    if (two === '}}') { depthT--; i++; continue; }
    if (txt[i] === '|' && depthL === 0 && depthT === 0) {
      const a = txt.slice(0, i);
      if (/^\s*([a-z-]+\s*=\s*("[^"]*"|'[^']*'|[^\s|]+)\s*)+$/i.test(a)) { attrs = a; content = txt.slice(i + 1); }
      break;
    }
  }
  const rs = /rowspan\s*=\s*"?(\d+)/i.exec(attrs);
  const cs = /colspan\s*=\s*"?(\d+)/i.exec(attrs);
  return { raw: content.trim(), rowspan: rs ? +rs[1] : 1, colspan: cs ? +cs[1] : 1 };
}

export function parseWikitables(text) {
  const tables = [];
  const lines = text.split('\n');
  let t = null, stack = [];
  let rowCells = null; // 当前行的原始单元格
  const flushRow = () => { if (t && rowCells && rowCells.length) t.rawRows.push(rowCells); rowCells = null; };
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const s = line.trim();
    if (s.startsWith('{|')) { if (t) stack.push({ t, rowCells }); t = { start: li, rawRows: [] }; rowCells = []; continue; }
    if (!t) continue;
    if (s.startsWith('|}')) {
      flushRow(); t.end = li; tables.push(t);
      const prev = stack.pop(); if (prev) { t = prev.t; rowCells = prev.rowCells; } else t = null;
      continue;
    }
    if (s.startsWith('|+')) continue; // caption
    if (s.startsWith('|-')) { flushRow(); rowCells = []; continue; }
    if (s.startsWith('!') || s.startsWith('|')) {
      if (!rowCells) rowCells = [];
      const header = s.startsWith('!');
      const body = s.slice(1);
      const parts = splitInline(body, header ? '!' : '|');
      // 表头行也可能用 || 分隔
      const parts2 = header ? parts.flatMap((p) => splitInline(p, '|')) : parts;
      for (const p of parts2) rowCells.push({ ...parseCell(p), header });
      continue;
    }
    // 续行：追加到上一个单元格
    if (rowCells && rowCells.length) rowCells[rowCells.length - 1].raw += '\n' + line;
  }
  // rowspan/colspan 展开
  for (const tb of tables) {
    const grid = []; const pending = []; // pending[col] = {cell, left}
    for (const cells of tb.rawRows) {
      const row = []; let col = 0; let k = 0;
      const place = () => { while (pending[col] && pending[col].left > 0) { row[col] = pending[col].cell; pending[col].left--; col++; } };
      place();
      while (k < cells.length) {
        const c = cells[k++];
        for (let x = 0; x < c.colspan; x++) {
          row[col] = c;
          if (c.rowspan > 1) pending[col] = { cell: c, left: c.rowspan - 1 };
          col++;
        }
        place();
      }
      // 行尾仍有 rowspan 占位
      while (pending[col] && pending[col].left > 0) { row[col] = pending[col].cell; pending[col].left--; col++; }
      grid.push(row.map((c) => (c ? { raw: c.raw, header: c.header } : { raw: '', header: false })));
    }
    tb.rows = grid;
    const first = grid[0] || [];
    tb.headers = first.every((c) => c.header) ? first.map((c) => c.raw) : [];
    delete tb.rawRows;
  }
  return tables;
}
