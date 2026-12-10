// 三角比大富豪 — 手札の並び替え（DOM にも通信にも触れない純粋関数）
// 並びは「カードIDの配列」として画面（ui.js）のメモリ上にだけ持つ。他の人には見えない。
// 標準の並び（sin → cos → tan の順・角度の小さい順・ジョーカーは最後）は game.js の handOf が決める。
// ここでは、その標準の並びに対して、自分で並べ替えた順番を保つ。

/**
 * 手札が変わったときに、メモしてある並びを新しい手札に合わせる。
 *  - 手札から消えたカードは外す（重複も取り除く）
 *  - 手札に増えたカードは、右端に足す（handIds の並び＝標準の並びの順）
 * @param {string[]|undefined} order  メモしてある並び
 * @param {string[]} handIds  いまの手札のカードID（標準の並び）
 */
export function reconcileOrder(order, handIds) {
  const inHand = new Set(handIds);
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(order) ? order : []) {
    if (inHand.has(id) && !seen.has(id)) { out.push(id); seen.add(id); }
  }
  for (const id of handIds) {
    if (!seen.has(id)) { out.push(id); seen.add(id); }
  }
  return out;
}

/** order の from 番目のカードを to 番目へ動かした新しい配列（範囲外は動かさない） */
export function moveCard(order, from, to) {
  const out = order.slice();
  const ok = i => Number.isInteger(i) && i >= 0 && i < out.length;
  if (!ok(from) || !ok(to) || from === to) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/** カード（id を持つもの）を、order の順に並べる。order に無いカードは、元の順のまま右端 */
export function applyOrder(cards, order) {
  const pos = new Map();
  (Array.isArray(order) ? order : []).forEach((id, i) => { if (!pos.has(id)) pos.set(id, i); });
  const known = [], unknown = [];
  for (const c of cards) (pos.has(c.id) ? known : unknown).push(c);
  known.sort((a, b) => pos.get(a.id) - pos.get(b.id));
  return [...known, ...unknown];
}

/**
 * ドラッグ中のカードを入れる位置。
 * centers はドラッグを始めたときの各カードの中心の x（左から順）、from はつかんだカードの番号、x はポインターの x。
 * つかんだカード以外で、中心がポインターより左にあるカードの数が、入れる位置（0〜n-1）になる。
 * 横座標だけで決める（縦に動いても変わらない）。
 */
export function dropIndex(centers, from, x) {
  let n = 0;
  centers.forEach((c, i) => { if (i !== from && c < x) n++; });
  return n;
}

/** カード i が、from を to へ動かしたあとに入る番号（つかんだカード自身は to） */
export function indexAfterMove(i, from, to) {
  if (i === from) return to;
  if (from < to && i > from && i <= to) return i - 1;
  if (from > to && i >= to && i < from) return i + 1;
  return i;
}
