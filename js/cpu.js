// 三角比大富豪 — CPU の考え方（純粋関数。DOM にも通信にも触れない）
// 1人用モード（solo-net.js）が、進行役の全状態（game.js の state）を渡して使う。
// 乱数は引数で差し替えられる（テストで固定するため）。
import { cardFromId, weakestCards } from './cards.js';
import { evaluatePlay, judgePlay, MAX_PLAY } from './rules.js';

/** CPU の反則：わざと出せない組を出す確率の目安 */
export const FOUL_LEVELS = {
  none: { label: 'なし', rate: 0 },
  sometimes: { label: 'ときどき', rate: 0.1 },
  often: { label: 'よく', rate: 0.25 },
};
export const DEFAULT_FOUL_LEVEL = 'sometimes';
export const FOUL_OPTIONS = Object.entries(FOUL_LEVELS).map(([k, v]) => [k, v.label]);
export const normalizeFoulLevel = level => (Object.hasOwn(FOUL_LEVELS, level) ? level : DEFAULT_FOUL_LEVEL);
export const foulRateOf = level => FOUL_LEVELS[normalizeFoulLevel(level)].rate;

/** 人間の反則な出しに、CPU がチャレンジを返す確率 */
export const CPU_CHALLENGE_RATE = 0.7;

/** CPU が動くまでの時間（ms） */
export const CPU_TIMING = {
  think: 1000,        // ふつうの手番
  afterHuman: 1500,   // 人間が直前に出した直後（チャレンジを押す余裕を残す）
  afterCpu: 3000,     // CPU が出した直後（反則かどうかに関係なく同じ。人間がチャレンジを押せるように、また待ち時間で反則が分からないように）
};

/** カード交換で、CPU が渡すカードを選ぶまでの時間（ms）。人間が交換の画面を読めるように少し長め */
export const CPU_EXCHANGE_DELAY = 2500;

/**
 * カード交換で CPU（上位）が渡すカード：手札のうち、いちばん弱いカードを count 枚（もらったカードも候補）
 * @returns {string[]}
 */
export function chooseCpuGive(game, pid, count) {
  return weakestCards(game.hands[pid] ?? [], count);
}

/** CPU の名前（人数の上限4人ぶん） */
export const CPU_NAMES = ['コンピュータ1', 'コンピュータ2', 'コンピュータ3', 'コンピュータ4'];

const fieldOf = game => (game.field ? { count: game.field.count, rank: game.field.rank, allJoker: game.field.allJoker } : null);

/** 手札を、ジョーカーと、強さ（rank）ごとの通常カードに分ける */
function splitHand(handIds) {
  const cards = handIds.map(cardFromId);
  const jokers = cards.filter(c => c.joker);
  const byRank = new Map();
  for (const c of cards) {
    if (c.joker) continue;
    if (!byRank.has(c.rank)) byRank.set(c.rank, []);
    byRank.get(c.rank).push(c);
  }
  return { cards, jokers, byRank };
}

/** 強さの目盛り（小さいほど弱い）。ジョーカーだけの組は最強 */
const strengthOf = (ev, revolution) => (ev.allJoker ? Infinity : (revolution ? -ev.rank : ev.rank));

/**
 * 場に出せる組（rules.js の判定で正当なもの）をすべて列挙する。
 * 同じ値の通常カード n 枚＋ジョーカー j 枚（合計1〜4枚）の形だけを考える。
 * @returns {{cardIds:string[], count:number, jokers:number, strength:number}[]}
 */
export function legalPlays(handIds, field, revolution = false) {
  const { jokers, byRank } = splitHand(handIds);
  const plays = [];
  const tryAdd = cards => {
    if (cards.length < 1 || cards.length > MAX_PLAY) return;
    if (field && cards.length !== field.count) return;   // 場と同じ枚数だけ出せる
    if (!judgePlay(field, cards, { revolution }).legal) return;
    const ev = evaluatePlay(cards, revolution);
    plays.push({
      cardIds: cards.map(c => c.id), count: cards.length,
      jokers: cards.filter(c => c.joker).length, strength: strengthOf(ev, revolution),
    });
  };
  for (const cs of byRank.values()) {
    for (let n = 1; n <= Math.min(cs.length, MAX_PLAY); n++) {
      for (let j = 0; j <= jokers.length && n + j <= MAX_PLAY; j++) tryAdd([...cs.slice(0, n), ...jokers.slice(0, j)]);
    }
  }
  for (let j = 1; j <= Math.min(jokers.length, MAX_PLAY); j++) tryAdd(jokers.slice(0, j));
  return plays;
}

/** いちばん弱い組。同じ強さなら、ジョーカーを使わない方、そのうえで枚数が多い方 */
export function weakestPlay(plays) {
  if (plays.length === 0) return null;
  return plays.slice().sort((a, b) => a.strength - b.strength || a.jokers - b.jokers || b.count - a.count)[0];
}

/**
 * わざと出す反則の候補（rules.js の judgePlay が反則と判定するものだけ）。
 * 値のそろっていない2枚、場より弱い組。場があるときは、場と同じ枚数の組だけを作る
 * （枚数違いは出せないので、反則の候補にしない）。
 * @returns {string[][]} カードIDの配列の一覧
 */
export function foulPlays(handIds, field, revolution = false) {
  const { cards: all, byRank } = splitHand(handIds);
  const size = field ? field.count : null;   // 場があるときは、この枚数の組だけ
  const candidates = [];
  // 値のそろっていない組：違う値のカード2枚を核に、残りは手札のほかのカードで埋める
  const mixedSize = size ?? 2;
  const firsts = [...byRank.values()].map(cs => cs[0]);
  if (mixedSize >= 2 && mixedSize <= MAX_PLAY && all.length >= mixedSize) {
    for (let i = 0; i < firsts.length; i++) {
      for (let k = i + 1; k < firsts.length; k++) {
        const pair = [firsts[i], firsts[k]];
        const fill = all.filter(c => !pair.includes(c)).slice(0, mixedSize - 2);
        candidates.push([...pair, ...fill]);
      }
    }
  }
  // 値はそろっているが場より弱い組
  for (const cs of byRank.values()) {
    for (let n = 1; n <= Math.min(cs.length, MAX_PLAY); n++) candidates.push(cs.slice(0, n));
  }
  return candidates
    .filter(cards => size === null || cards.length === size)
    .filter(cards => !judgePlay(field, cards, { revolution }).legal)
    .map(cards => cards.map(c => c.id));
}

/**
 * CPU（pid）の手番の動きを決める。
 * @param game 進行役の全状態
 * @returns {{type:'play', cardIds:string[], foul:boolean} | {type:'pass'}}
 */
export function chooseCpuMove(game, pid, { rng = Math.random, foulRate = 0 } = {}) {
  if (game.phase === 'lastCall') return { type: 'pass' };
  const hand = game.hands[pid] ?? [];
  const field = fieldOf(game);
  if (foulRate > 0 && rng() < foulRate) {
    const fouls = foulPlays(hand, field, game.revolution);
    if (fouls.length > 0) {
      const i = Math.min(fouls.length - 1, Math.floor(rng() * fouls.length));
      return { type: 'play', cardIds: fouls[i], foul: true };
    }
  }
  const best = weakestPlay(legalPlays(hand, field, game.revolution));
  if (best) return { type: 'play', cardIds: best.cardIds, foul: false };
  return { type: 'pass' };
}

/**
 * 人間が直前に出した組が反則のとき、CPU がチャレンジを返すか（反則でないものには返さない）。
 * 反則のときだけ乱数を使う。
 */
export function cpuWantsChallenge(game, humanIds, { rng = Math.random, rate = CPU_CHALLENGE_RATE } = {}) {
  const lp = game.lastPlay;
  if (!lp || lp.status !== 'open' || lp.legal || game.phase === 'finished') return false;
  if (!humanIds.includes(lp.by)) return false;
  return rng() < rate;
}

/** チャレンジを押す CPU（まだ上がっていない CPU を優先） */
export function pickChallenger(game, cpuIds) {
  const lp = game.lastPlay;
  const cands = cpuIds.filter(id => id !== lp?.by && game.seats.some(p => p.id === id));
  return cands.find(id => !game.finished.includes(id)) ?? cands[0] ?? null;
}

/** CPU が動くまでの時間（ms） */
export function cpuDelay(game, humanIds, timing = CPU_TIMING) {
  const lp = game.lastPlay;
  if (lp && lp.status === 'open') {
    if (humanIds.includes(lp.by)) return timing.afterHuman;
    return timing.afterCpu;
  }
  return timing.think;
}
