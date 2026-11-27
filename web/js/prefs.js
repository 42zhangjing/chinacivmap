// 显示偏好（对外分享版的默认值）。
//   religion：宗教相关内容（信仰产出、宗教场所 / 信众估计视角、省面板「最突出：信仰」）默认隐藏，
//             可在右下角「图层」里打开，或用地址参数 ?religion=1 / #…&religion=1 打开（会记住）。
const KEY = 'chinaciv:showReligion';
const ls = (fn) => { try { return fn(); } catch { return null; } };
function fromUrl() {
  const m = /[?&#]religion=([01])\b/.exec(location.search + location.hash);
  return m ? m[1] === '1' : null;
}
const u = fromUrl();
if (u != null) ls(() => localStorage.setItem(KEY, u ? '1' : '0'));
export const prefs = { religion: u ?? ls(() => localStorage.getItem(KEY)) === '1' };
export function setReligion(on) { ls(() => localStorage.setItem(KEY, on ? '1' : '0')); location.reload(); }
// 产出列表过滤：关闭宗教内容时去掉「信仰」
export const noFaith = (k) => prefs.religion || k !== 'faith';
// 视角是否属于宗教内容
export const isReligionLens = (L) => L && (L.id === 'civ:faith' || (L.layers || []).some((x) => x === 'religion' || x === 'religion_sites'));
