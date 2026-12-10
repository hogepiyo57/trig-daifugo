// 三角比大富豪 — 画面に埋め込む値を安全にする小道具（DOM を使わない純粋関数）
// オンラインでは pub・room・members の中身を、ほかの端末（ホストや参加者）が書く。
// 悪意のある人が細工した値を書いても、画面でスクリプトが動かないように、
// innerHTML に入れる値は必ずここの関数を通す。
//   文字列・ID … esc()
//   数         … num()（数でなければ 0）
//   カードID   … safeCards()（決まった形のIDだけをカードにする。それ以外は捨てる）
//   TeX        … ネットから来た TeX はそのまま KaTeX に渡さない。
//                式はカードIDから作り直し（explainTexOf）、文中の $…$ は値の形だけ許す（texInlineSafe）
import { cardFromId, cardExplainTex } from './cards.js';

/** HTML に埋め込む文字列（属性値にも使える） */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 数として埋め込む（NaN・Infinity・数でないものは 0） */
export const num = v => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 配列でなければ空の配列 */
export const arr = v => (Array.isArray(v) ? v : []);

/** オブジェクトでなければ空のオブジェクト（キーの参照用） */
export const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** カードID → カード（形が正しくなければ null） */
export function safeCard(id) {
  if (typeof id !== 'string' || id.length > 12) return null;
  try {
    const c = cardFromId(id);
    cardExplainTex(c); // 値が求まらない角（例 s1-sin999）はここで例外になる
    return c;
  } catch {
    return null;
  }
}

/** カードIDの配列 → 正しいカードだけの配列 */
export const safeCards = ids => arr(ids).map(safeCard).filter(Boolean);

/** カードIDの配列から「sin60° = √3/2」の TeX を作り直す（ネットから来た TeX は使わない） */
export const explainTexOf = ids => safeCards(ids).map(cardExplainTex);

// 値の TeX（cards.js の valueTex が作る形）だけを許す：0, 1, -2, \sqrt{3}, 2\sqrt{3}, \frac{1}{2}, -\frac{\sqrt{3}}{2} など
const NUM_PART = String.raw`(?:\d{1,3}|\\sqrt\{[123]\}|\d{1,3}\\sqrt\{[123]\})`;
const VALUE_TEX_RE = new RegExp(String.raw`^-?(?:${NUM_PART}|\\frac\{${NUM_PART}\}\{\d{1,3}\})$`);
export const isValueTex = s => typeof s === 'string' && VALUE_TEX_RE.test(s);

/**
 * 文中の $…$ だけ TeX にする（ネットから来た文用）。
 * $…$ の中が値の形でなければ TeX にせず、ふつうの文字としてエスケープして出す。
 * @param {string} s
 * @param {(src: string) => string} texFn  TeX → HTML（KaTeX など）
 */
export function texInlineSafe(s, texFn) {
  return String(s ?? '').split(/(\$[^$]+\$)/).map(p => {
    if (/^\$[^$]+\$$/.test(p)) {
      const inner = p.slice(1, -1);
      return isValueTex(inner) ? texFn(inner) : esc(p);
    }
    return esc(p);
  }).join('');
}
