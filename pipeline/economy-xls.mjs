// 统计年鉴 xls/xlsx 表格通用读取：合并单元格展开、多行表头拼接、数据行识别
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

export const cleanName = (s) => String(s ?? '').replace(/[\s　 ]+/g, '').replace(/^[#＃]|^其中[:：]?|^\d+[.、]/g, '').replace(/[（(]注?\d*[)）]$/, '').replace(/\*+$/, '');
const numOf = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = String(v).replace(/[,，\s]/g, '');
  if (/^-?\d+(\.\d+)?$/.test(t)) return +t;
  return null;
};

// 读一个工作表 → {title, header:[label], rows:[{name, raw:[...], nums:[...], ctx}]}
export function readSheet(ws) {
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
  // 展开合并单元格
  for (const m of ws['!merges'] || []) {
    const v = aoa[m.s.r]?.[m.s.c];
    for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) {
      if (!aoa[r]) aoa[r] = []; if (aoa[r][c] == null) aoa[r][c] = v;
    }
  }
  const title = (aoa.find((r) => r && r.some((x) => x != null && String(x).trim())) || []).filter((x) => x != null).join(' ').trim();
  // 第一个数据行：首列是中文名，后面至少一个数
  let first = -1;
  for (let r = 0; r < aoa.length; r++) {
    const row = aoa[r] || [];
    const nm = cleanName(row[0]);
    if (!/[一-龥]/.test(nm)) continue;
    const nums = row.slice(1).filter((x) => numOf(x) != null && !(typeof x === 'number' && x >= 1990 && x <= 2030 && Number.isInteger(x) && r < 12)).length;
    if (nums >= 1 && r >= 2) { first = r; break; }
  }
  if (first < 0) return { title, header: [], rows: [] };
  const ncol = Math.max(...aoa.map((r) => (r ? r.length : 0)));
  const header = [];
  for (let c = 0; c < ncol; c++) {
    const parts = [];
    for (let r = 1; r < first; r++) { const v = aoa[r]?.[c]; if (v != null && String(v).trim()) { const s = String(v).replace(/\s+/g, ''); if (!parts.includes(s)) parts.push(s); } }
    header.push(parts.join('|'));
  }
  const rows = []; let ctx = null;
  for (let r = first; r < aoa.length; r++) {
    const row = aoa[r] || [];
    const rawName = row[0] == null ? '' : String(row[0]);
    const name = cleanName(rawName);
    if (!name || /^注|^资料来源|^说明/.test(name)) continue;
    const nums = row.map(numOf);
    const has = nums.slice(1).some((x) => x != null);
    const indent = /^[\s　]+/.test(rawName);
    if (!has) { if (!indent) ctx = name; continue; }
    rows.push({ name, raw: row, nums, ctx, indent });
  }
  return { title, header, rows };
}

export function readBook(file) {
  const wb = XLSX.readFile(file);
  return wb.SheetNames.map((s) => ({ file, sheet: s, ...readSheet(wb.Sheets[s]) }));
}

// 在目录里按标题正则找表（递归）
export function findTables(dir, titleRe, { fileRe = /\.xlsx?$/i } = {}) {
  const out = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (fileRe.test(f) && !f.startsWith('~$')) {
        let books; try { books = readBook(p); } catch { continue; }
        for (const t of books) if (titleRe.test(t.title.replace(/\s+/g, ''))) out.push(t);
      }
    }
  };
  walk(dir);
  return out;
}

// 选列：header 匹配 inc 且不匹配 exc；有年份时优先 year
export function pickCol(header, inc, exc = null, year = null) {
  const cand = header.map((h, i) => [h, i]).filter(([h, i]) => i > 0 && inc.test(h) && !(exc && exc.test(h)));
  if (!cand.length) return -1;
  if (year) { const y = cand.filter(([h]) => h.includes(String(year))); if (y.length) return y[0][1]; }
  return cand[0][1];
}
