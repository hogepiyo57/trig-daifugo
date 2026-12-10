// 三角比大富豪 — 出し札の判定（純粋関数）
import { MAX_RANK, ZERO_RANK, cardExplainText, cardExplainTex, rankValue, valueTex } from './cards.js';

export const MAX_PLAY = 4;

export const REASONS = {
  mismatch: '同じ値のカードではありません',
  count: '場と枚数が違います',
  weak: '場より強くありません',
};

/**
 * 出した札の組を評価する。
 * 戻り値: { count, sameValue, allJoker, rank, isZero }
 *  - rank: 組の値の強さ（ジョーカーは他カードの値に合わせる）。
 *          同値でない組は「いちばん強いカード」の強さを使う（確定後の場の扱い用）。
 *  - allJoker: 全部ジョーカー（最強として扱う）
 */
export function evaluatePlay(cards, revolution = false) {
  const normals = cards.filter(c => !c.joker);
  const count = cards.length;
  if (normals.length === 0) {
    return { count, sameValue: true, allJoker: true, rank: revolution ? 0 : MAX_RANK, isZero: false };
  }
  const ranks = normals.map(c => c.rank);
  const sameValue = ranks.every(r => r === ranks[0]);
  const rank = sameValue ? ranks[0] : (revolution ? Math.min(...ranks) : Math.max(...ranks));
  return { count, sameValue, allJoker: false, rank, isZero: sameValue && rank === ZERO_RANK };
}

/** play が field より強いか（field は evaluatePlay の結果に準じる形） */
export function isStronger(play, field, revolution = false) {
  if (field.allJoker) return false;     // 全部ジョーカーの場には誰も勝てない
  if (play.allJoker) return true;       // ジョーカーだけの組は通常の組に勝つ
  return revolution ? play.rank < field.rank : play.rank > field.rank;
}

/**
 * 出した組が反則かどうかを判定する。
 * @param field 場（null なら空）。{ count, rank, allJoker }
 * @param cards 出した札（カードオブジェクトの配列）
 * @param settings { revolution: 現在革命中か }
 * @returns { legal, reason: null|'mismatch'|'count'|'weak', reasonText, detail, explanations:[{id,text,tex}] }
 * 反則が複数あるときの優先順: 同値でない → 枚数が違う → 弱い
 */
export function judgePlay(field, cards, settings = {}) {
  const revolution = !!settings.revolution;
  const ev = evaluatePlay(cards, revolution);
  let reason = null;
  if (!ev.sameValue) reason = 'mismatch';
  else if (field && field.count !== ev.count) reason = 'count';
  else if (field && !isStronger(ev, field, revolution)) reason = 'weak';
  const explanations = cards.map(c => ({ id: c.id, text: cardExplainText(c), tex: cardExplainTex(c), joker: c.joker }));
  return {
    legal: reason === null,
    reason,
    reasonText: reason ? REASONS[reason] : '反則ではありません',
    explanations,
    detail: describeDetail(reason, field, ev, revolution),
  };
}

/** 反則の補足説明。値は「$…$」でくるんだ TeX（画面で KaTeX に変換する） */
function describeDetail(reason, field, ev, revolution) {
  if (!reason) return '';
  if (reason === 'mismatch') return '値がそろっていない組は出せません。';
  if (reason === 'count') return `場は${field.count}枚、出したのは${ev.count}枚です。`;
  const show = (allJoker, rank) => (allJoker ? 'ジョーカー' : '$' + valueTex(rankValue(rank)) + '$');
  const fieldText = show(field.allJoker, field.rank);
  const playText = show(ev.allJoker, ev.rank);
  return revolution
    ? `革命中は小さい値ほど強くなります。場は ${fieldText}、出した値は ${playText} です。`
    : `場は ${fieldText}、出した値は ${playText} です。`;
}

/** 場に必要な条件の文（ヒント「値」のときだけ画面に出す） */
export function requirementText(field, revolution) {
  if (!field) return '好きな同じ値の組を出せます（1〜4枚）';
  if (field.allJoker) return 'ジョーカーには勝てません（パス）';
  return `同じ値を${field.count}枚、${revolution ? 'より強いもの（革命中は小さい値が強い）' : 'より強いもの'}`;
}
