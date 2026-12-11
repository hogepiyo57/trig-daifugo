// 三角比大富豪 — カードの定義と正確な値
// 値は「sign・(p/q)・√r」の形（r は 1,2,3）で正確に持ち、浮動小数の比較はしない。

export const ANGLES = [0, 30, 45, 60, 90, 120, 135, 150, 180];
export const FUNCS = ['sin', 'cos', 'tan'];

// 値の表現: { n: 符号つき整数の分子, d: 正の分母, r: 根号の中(1,2,3) }  値 = n/d・√r
const V = (n, d = 1, r = 1) => ({ n, d, r });
const ZERO = V(0);

// 角度ごとの正確な値（tan90° はジョーカー）
const TABLE = {
  sin: { 0: ZERO, 30: V(1, 2), 45: V(1, 2, 2), 60: V(1, 2, 3), 90: V(1), 120: V(1, 2, 3), 135: V(1, 2, 2), 150: V(1, 2), 180: ZERO },
  cos: { 0: V(1), 30: V(1, 2, 3), 45: V(1, 2, 2), 60: V(1, 2), 90: ZERO, 120: V(-1, 2), 135: V(-1, 2, 2), 150: V(-1, 2, 3), 180: V(-1) },
  tan: { 0: ZERO, 30: V(1, 3, 3), 45: V(1), 60: V(1, 1, 3), 120: V(-1, 1, 3), 135: V(-1), 150: V(-1, 3, 3), 180: ZERO },
};

export function valueOf(func, angle) {
  const v = TABLE[func]?.[angle];
  if (!v) throw new Error(`値が定義されていません: ${func}${angle}`);
  return v;
}

const sign = v => Math.sign(v.n);

/** 2つの値を正確に比較する（a<b なら負、等しければ0、a>b なら正） */
export function compareValues(a, b) {
  const sa = sign(a), sb = sign(b);
  if (sa !== sb) return sa - sb;
  if (sa === 0) return 0;
  // |a|^2 = n^2 r / d^2 を通分して比較
  const lhs = a.n * a.n * a.r * b.d * b.d;
  const rhs = b.n * b.n * b.r * a.d * a.d;
  const absCmp = Math.sign(lhs - rhs);
  return sa > 0 ? absCmp : -absCmp;
}

export const valueKey = v => (v.n === 0 ? '0' : `${v.n}/${v.d}r${v.r}`);

// 13段階の強さ（rank 0 = 最弱 -√3、rank 12 = 最強 √3）
const DISTINCT = (() => {
  const map = new Map();
  for (const f of FUNCS) for (const a of ANGLES) {
    const v = TABLE[f][a];
    if (v) map.set(valueKey(v), v);
  }
  return [...map.values()].sort(compareValues);
})();
export const RANK_COUNT = DISTINCT.length; // 13
export const MAX_RANK = RANK_COUNT - 1;
export const ZERO_RANK = DISTINCT.findIndex(v => v.n === 0);
export const rankValue = rank => DISTINCT[rank];
export const rankOfValue = v => DISTINCT.findIndex(x => compareValues(x, v) === 0);

// ---- 表記 ----
/** 値の TeX 表記（例: -\frac{\sqrt{3}}{2}） */
export function valueTex(v) {
  if (v.n === 0) return '0';
  const neg = v.n < 0 ? '-' : '';
  const a = Math.abs(v.n);
  const root = v.r === 1 ? '' : `\\sqrt{${v.r}}`;
  let body;
  if (v.d === 1) body = root ? (a === 1 ? root : `${a}${root}`) : `${a}`;
  else body = `\\frac{${root ? (a === 1 ? root : `${a}${root}`) : a}}{${v.d}}`;
  return neg + body;
}

/** 値の平文表記（例: −√3/2） */
export function valueText(v) {
  if (v.n === 0) return '0';
  const neg = v.n < 0 ? '−' : '';
  const a = Math.abs(v.n);
  const root = v.r === 1 ? '' : `√${v.r}`;
  const top = root ? (a === 1 ? root : `${a}${root}`) : `${a}`;
  return neg + (v.d === 1 ? top : `${top}/${v.d}`);
}

// ---- カード ----
// 通常カード: { id, set, func, angle, joker:false, rank }
// ジョーカー: { id, set, func:'tan', angle:90, joker:true, rank:null }

export function makeSet(setNo) {
  const cards = [];
  for (const func of FUNCS) for (const angle of ANGLES) {
    if (func === 'tan' && angle === 90) continue;
    cards.push({ id: `s${setNo}-${func}${angle}`, set: setNo, func, angle, joker: false, rank: rankOfValue(valueOf(func, angle)) });
  }
  return cards;
}

export function makeJoker(no) {
  return { id: `J${no}`, set: no, func: 'tan', angle: 90, joker: true, rank: null };
}

/** デッキを作る（size: 27 = 1セット＋ジョーカー1、54 = 2セット＋ジョーカー2） */
export function makeDeck(size) {
  if (size === 27) return [...makeSet(1), makeJoker(1)];
  if (size === 54) return [...makeSet(1), ...makeSet(2), makeJoker(1), makeJoker(2)];
  throw new Error(`デッキの枚数は 27 か 54: ${size}`);
}

/** Fisher–Yates シャッフル（新しい配列を返す） */
export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 全部を均等に配る。余りは先頭の席から1枚ずつ。 */
export function deal(deck, nPlayers) {
  const hands = Array.from({ length: nPlayers }, () => []);
  const base = Math.floor(deck.length / nPlayers);
  const extra = deck.length % nPlayers;
  let k = 0;
  for (let p = 0; p < nPlayers; p++) {
    const n = base + (p < extra ? 1 : 0);
    hands[p] = deck.slice(k, k + n);
    k += n;
  }
  return hands;
}

/** カードIDからカードを復元する */
export function cardFromId(id) {
  const j = /^J(\d+)$/.exec(id);
  if (j) return makeJoker(Number(j[1]));
  const m = /^s(\d+)-(sin|cos|tan)(\d+)$/.exec(id);
  if (!m) throw new Error(`不正なカードID: ${id}`);
  const func = m[2], angle = Number(m[3]);
  return { id, set: Number(m[1]), func, angle, joker: false, rank: rankOfValue(valueOf(func, angle)) };
}

export const cardValue = c => (c.joker ? null : valueOf(c.func, c.angle));

/** カード面の TeX（例: \mathrm{sin}60^\circ。関数名と角の間は空けない） */
export const cardTex = c => `\\mathrm{${c.func}}${c.angle}^\\circ`;
/** カード面の平文（例: sin60°） */
export const cardLabel = c => `${c.func}${c.angle}°`;

/** 値の説明（平文）例: 「cos120° = −1/2」。ジョーカーは「tan90°（ジョーカー）」 */
export function cardExplainText(c) {
  if (c.joker) return `${cardLabel(c)}（ジョーカー：値なし）`;
  return `${cardLabel(c)} = ${valueText(cardValue(c))}`;
}
export function cardExplainTex(c) {
  if (c.joker) return `${cardTex(c)}\\ \\text{（ジョーカー）}`;
  return `${cardTex(c)} = ${valueTex(cardValue(c))}`;
}

// ---- カード交換で使う「強い順」「弱い順」（革命なしの通常の強さ） ----
// 強い順：ジョーカー → 値の大きい順。同じ強さのときはカードIDの順（文字コード順）で、毎回同じ結果になる。
const idOrder = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function strongFirst(a, b) {
  if (a.joker !== b.joker) return a.joker ? -1 : 1;
  if (!a.joker && a.rank !== b.rank) return b.rank - a.rank;
  return idOrder(a, b);
}
function weakFirst(a, b) {
  if (a.joker !== b.joker) return a.joker ? 1 : -1;
  if (!a.joker && a.rank !== b.rank) return a.rank - b.rank;
  return idOrder(a, b);
}

/** 手札（カードID）のうち、いちばん強いカード k 枚のID（強い順） */
export const strongestCards = (ids, k) => ids.map(cardFromId).sort(strongFirst).slice(0, Math.max(0, k)).map(c => c.id);
/** 手札（カードID）のうち、いちばん弱いカード k 枚のID（弱い順） */
export const weakestCards = (ids, k) => ids.map(cardFromId).sort(weakFirst).slice(0, Math.max(0, k)).map(c => c.id);

/** 手札の並べ替え（強さ順、ジョーカーは右端） */
export function sortHand(cards, revolution = false) {
  return cards.slice().sort((a, b) => {
    if (a.joker !== b.joker) return a.joker ? 1 : -1;
    if (a.joker) return a.id.localeCompare(b.id);
    const d = revolution ? b.rank - a.rank : a.rank - b.rank;
    if (d) return d;
    return FUNCS.indexOf(a.func) - FUNCS.indexOf(b.func) || a.angle - b.angle || a.set - b.set;
  });
}
