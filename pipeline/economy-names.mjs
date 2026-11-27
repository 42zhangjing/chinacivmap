// 统计表里的地名 → DataV 行政区划代码
const ETH = '蒙古|回|藏|维吾尔|苗|彝|壮|布依|朝鲜|满|侗|瑶|白|土家|哈尼|哈萨克|傣|黎|傈僳|佤|畲|高山|拉祜|水|东乡|纳西|景颇|柯尔克孜|土|达斡尔|仫佬|羌|布朗|撒拉|毛南|仡佬|锡伯|阿昌|普米|塔吉克|怒|乌孜别克|俄罗斯|鄂温克|德昂|保安|裕固|京|塔塔尔|独龙|鄂伦春|赫哲|门巴|珞巴|基诺|各';
const ETH_RE = new RegExp('(?:' + ETH + ')族$');
export function core(name) {
  let s = String(name || '').replace(/[\s　·]/g, '').replace(/[（(].*?[)）]/g, '');
  const s2 = s.replace(/(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|省|自治州|自治县|自治旗|地区|林区|特区|新区|矿区|盟|市|县|区|州|旗)$/, '');
  if (s2.length >= 2) s = s2; // "贵州" 不能剥成 "贵"
  for (let k = 0; k < 4 && ETH_RE.test(s); k++) { const s3 = s.replace(ETH_RE, ''); if (s3.length < 2) break; s = s3; }
  return s;
}
// 在候选 [{ad, name}] 里找 name；返回 adcode 或 null
export function matchName(name, cands) {
  const n = String(name || '').replace(/[\s　]/g, '');
  if (!n) return null;
  let hit = cands.filter((c) => c.name === n);
  if (hit.length === 1) return hit[0].ad;
  const cn = core(n);
  if (!cn) return null;
  hit = cands.filter((c) => core(c.name) === cn);
  if (hit.length === 1) return hit[0].ad;
  if (hit.length > 1) { // 同核心名（如 X市 与 X县）：按后缀区分
    const suf = n.slice(-1); const h2 = hit.filter((c) => c.name.endsWith(suf)); if (h2.length === 1) return h2[0].ad;
    return null;
  }
  if (cn.length >= 2) {
    hit = cands.filter((c) => { const cc = core(c.name); return cc.length >= 2 && (cc.startsWith(cn) || cn.startsWith(cc)); });
    if (hit.length === 1) return hit[0].ad;
  }
  return null;
}
