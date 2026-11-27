// 临时诊断脚本（调试用）：打印年鉴表头中 小计/合计 的列位置与分组标签行
import XLSX from 'xlsx';
const nn = (s) => String(s ?? '').replace(/[\s　]/g, '');
for (const f of process.argv.slice(2)) {
  const wb = XLSX.readFile(f); const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  for (let i = 0; i < 8; i++) { const r = (rows[i] || []).map(nn); const ix = r.map((x, j) => [x, j]).filter(([x]) => /小计|合计/.test(x)).map(([x, j]) => x + j); if (ix.length) console.log(f, i, ix.length, ix.join(' ')); }
  for (let i = 0; i < 8; i++) { const r = (rows[i] || []).map(nn); const g = r.map((x, j) => [x, j]).filter(([x, j]) => x && j > 0); if (g.length >= 15 && g.length <= 30) console.log('grp', i, g.map(([x, j]) => j + ':' + x.slice(0, 8)).join(' ')); }
}
