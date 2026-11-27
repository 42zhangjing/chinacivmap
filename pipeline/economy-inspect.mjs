// 调试用：列出每个维基页面里各表格的年份、表头、前两行
import fs from 'node:fs'; import path from 'node:path';
import { ROOT } from '../lib/grid.mjs'; import { parseTables } from './economy-wikitables.mjs';
const dir = path.join(ROOT, 'raw/economy/wiki');
const pat = process.argv[2] || '';
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f.includes(pat))) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const ts = parseTables(j.html);
  console.log('#####', f, ts.length);
  for (const t of ts) {
    if (process.argv[3] === 'all' || t.index < 3 || (t.year && t.year >= 2022)) {
      console.log(' T' + t.index, t.year, '|', t.heading.slice(0, 30), '|', t.caption.slice(0, 30), 'rows', t.rows.length);
      console.log('   H:', t.header.map((h) => h.slice(0, 40)).join(' ¦ '));
      t.rows.slice(0, 2).forEach((r) => console.log('   R:', r.join(' ¦ ').slice(0, 250)));
    }
  }
}
