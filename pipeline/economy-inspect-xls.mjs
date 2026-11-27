// 调试：在年鉴目录里按标题找表，打印表头与前几行
import { findTables } from './economy-xls.mjs';
const [dir, re, n = 4] = process.argv.slice(2);
for (const t of findTables(dir, new RegExp(re))) {
  console.log('##', t.file.split(/[\/]/).slice(-2).join('/'), '[' + t.sheet + ']', t.title.slice(0, 60), 'rows', t.rows.length);
  console.log('  H:', t.header.map((h, i) => i + ':' + h.slice(0, 28)).filter((x) => !/^\d+:$/.test(x)).join(' ¦ '));
  t.rows.slice(0, +n).forEach((r) => console.log('  R:', r.ctx || '', '>', r.name, r.nums.slice(1, 12).join(' ')));
}
