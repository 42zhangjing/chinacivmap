// 解析维基百科 wikitext：信息框 GDP 字段 + 正文中的「第一产业增加值 X 亿元」类句子
// 所有数值都来自条目文本本身（条目通常引用当地统计公报）。

export function stripMarkup(s) {
  return String(s || '')
    .replace(/<ref[^>]*\/>/g, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'''?/g, '')
    .replace(/&nbsp;/g, ' ');
}

// 把 "5,006.70亿" / "1.2万亿" / "{{CNY|1234}}亿元" / "¥ 1234.5 亿元" / "2,345,678万元" 转成 亿元
export function parseYi(s) {
  let t = stripMarkup(s).replace(/\{\{[^{}]*?\|([\d.,\s]+)\}\}/g, '$1').replace(/[¥￥,，\s]/g, '').replace(/人民币/g, '');
  let m = t.match(/(\d+(?:\.\d+)?)万亿/);
  if (m) return +m[1] * 10000;
  m = t.match(/(\d+(?:\.\d+)?)亿/);
  if (m) return +m[1];
  m = t.match(/(\d+(?:\.\d+)?)万元/);
  if (m) return +m[1] / 10000;
  m = t.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return null; // 无单位：不猜
  return null;
}

function field(w, key) {
  // 信息框字段：| key = value（到行尾；值内可能有 ref）
  const re = new RegExp('\\|\\s*' + key + '\\s*=([^\\n]*)', 'i');
  const m = w.match(re);
  return m ? m[1] : null;
}

export function parseInfobox(w) {
  if (!w) return {};
  const out = {};
  const g = field(w, 'GDP');
  if (g != null) {
    const v = parseYi(g);
    if (v != null && v > 0) out.gdp = v;
  }
  const ga = field(w, 'GDP_as_of') || field(w, 'GDP_year') || field(w, 'GDP年份');
  if (ga) { const m = stripMarkup(ga).match(/(20\d\d|19\d\d)/); if (m) out.gdpYear = +m[1]; }
  if (out.gdp && !out.gdpYear && g) { const m = stripMarkup(g).match(/(20\d\d)年/); if (m) out.gdpYear = +m[1]; }
  const pc = field(w, 'GDPPC');
  if (pc) {
    const t = stripMarkup(pc).replace(/[,，¥￥\s]/g, '');
    const m = t.match(/^(\d+(?:\.\d+)?)(万)?/);
    if (m) { const v = +m[1] * (m[2] ? 10000 : 1); if (v > 1000 && v < 2e6) out.gdppc = v; }
  }
  // ref 里的统计公报年份（用于 GDP_as_of 缺失时）
  if (out.gdp && !out.gdpYear && g) { const m = g.match(/(20\d\d)年[^<]{0,40}统计公报/); if (m) out.gdpYear = +m[1]; }
  return out;
}

// 正文抽取：返回 [{key, value(亿元), year, snippet}]
const PATS = [
  ['gdpText', /(?:地区生产总值|生产总值|GDP)[（(]?[^。；;，,]{0,12}?[)）]?(?:达到|达|为|实现|完成|共计|约|突破)?\s*(\d[\d,，.]*\s*(?:万亿|亿|万)元)/g],
  ['primary', /第一产业(?:实现)?增加值(?:达到|达|为|实现|完成)?\s*(\d[\d,，.]*\s*(?:亿|万)元)/g],
  ['secondary', /第二产业(?:实现)?增加值(?:达到|达|为|实现|完成)?\s*(\d[\d,，.]*\s*(?:亿|万)元)/g],
  ['tertiary', /第三产业(?:实现)?增加值(?:达到|达|为|实现|完成)?\s*(\d[\d,，.]*\s*(?:亿|万)元)/g],
  ['industryVA', /(?:规模以上)?工业增加值(?:达到|达|为|实现|完成)?\s*(\d[\d,，.]*\s*(?:亿|万)元)/g],
  ['fiscalRev', /(?:一般公共预算收入|地方一般公共预算收入|地方财政一般预算收入|一般预算收入|地方财政收入)(?:达到|达|为|实现|完成|共)?\s*(\d[\d,，.]*\s*(?:亿|万)元)/g],
];
export function extractBody(w) {
  if (!w) return [];
  const text = stripMarkup(w).replace(/\{\{[^{}]*\}\}/g, '');
  const out = [];
  for (const [key, re] of PATS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const v = parseYi(m[1]);
      if (v == null) continue;
      // 年份：匹配位置之前 120 字内最后出现的 "20xx年"
      const before = text.slice(Math.max(0, m.index - 120), m.index);
      const ys = [...before.matchAll(/(20[0-3]\d)年/g)];
      const year = ys.length ? +ys[ys.length - 1][1] : null;
      // 规划目标 / 预测（"提出到2025年…突破4200亿元"）不是统计值
      const sStart = Math.max(text.lastIndexOf('。', m.index), text.lastIndexOf('\n', m.index), m.index - 80);
      const near = text.slice(sStart + 1, m.index + m[0].length); // 同一句内
      if (/目标|规划|预计|预期|力争|争取|计划|有望|将达|将突破|到20\d\d年|至20\d\d年|同城化|都市圈|经济圈|城市群|全省|全区|全国/.test(near)) continue;
      out.push({ key, value: v, year, snippet: text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 5).replace(/\s+/g, ' ') });
    }
  }
  return out;
}

// 选最新年份的值（同年多值取第一次出现）
export function latestBy(facts, key, minYear = 2015) {
  const c = facts.filter((f) => f.key === key && f.year && f.year >= minYear);
  if (!c.length) return null;
  c.sort((a, b) => b.year - a.year);
  return c[0];
}
