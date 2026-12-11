// 三角比大富豪 — CPU の考え方（js/cpu.js）のテスト（純粋関数。乱数は固定する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardFromId } from '../js/cards.js';
import { judgePlay } from '../js/rules.js';
import { createGame, applyAction } from '../js/game.js';
import {
  FOUL_LEVELS, foulRateOf, normalizeFoulLevel, CPU_CHALLENGE_RATE, CPU_TIMING,
  legalPlays, weakestPlay, foulPlays, chooseCpuMove, cpuWantsChallenge, pickChallenger, cpuDelay,
  chooseCpuGive, CPU_EXCHANGE_DELAY,
} from '../js/cpu.js';

const C = id => cardFromId(id);
const rankOf = id => C(id).rank;

/** 手札を決めたゲーム（p1 が人間、c1・c2 が CPU）。先手は firstSeat 番 */
function fixedGame(hands, { firstSeat = 0, settings = {} } = {}) {
  const players = Object.keys(hands).map(id => ({ id, name: id }));
  const g = createGame({ settings: { revolution: true, ...settings }, players, firstSeat, rng: () => 0.5 });
  for (const id of Object.keys(hands)) g.hands[id] = hands[id].slice();
  return g;
}
const act = (g, a) => { const r = applyAction(g, a); assert.equal(r.error, null, r.error); return r.state; };
const isLegal = (ids, field, revolution = false) => judgePlay(field, ids.map(C), { revolution }).legal;

// sin30 = cos60 = 1/2（同じ値）、sin90 = tan45 = 1、cos0 = 1
const HAND = ['s1-sin30', 's1-cos60', 's1-sin90', 's1-tan45', 's1-cos120', 'J1'];

test('反則の確率：なし=0、ときどき=約10%、よく=約25%（既定はときどき）', () => {
  assert.equal(FOUL_LEVELS.none.rate, 0);
  assert.equal(FOUL_LEVELS.sometimes.rate, 0.1);
  assert.equal(FOUL_LEVELS.often.rate, 0.25);
  assert.equal(foulRateOf('none'), 0);
  assert.equal(foulRateOf(undefined), 0.1);
  assert.equal(foulRateOf('でたらめ'), 0.1);
  assert.equal(normalizeFoulLevel('often'), 'often');
  assert.equal(CPU_CHALLENGE_RATE, 0.7);
  assert.deepEqual(CPU_TIMING, { think: 1000, afterHuman: 1500, afterCpu: 3000 });
});

test('legalPlays：場が空なら、同じ値の組（ジョーカー入りも）をすべて数え、どれも rules.js で正当', () => {
  const plays = legalPlays(HAND, null);
  assert.ok(plays.length > 0);
  for (const p of plays) assert.ok(isLegal(p.cardIds, null), p.cardIds.join(','));
  const has = ids => plays.some(p => p.cardIds.length === ids.length && ids.every(i => p.cardIds.includes(i)));
  assert.ok(has(['s1-sin30']));
  assert.ok(has(['s1-sin30', 's1-cos60']), '同じ値の2枚');
  assert.ok(has(['s1-sin30', 's1-cos60', 'J1']), 'ジョーカーを足した3枚');
  assert.ok(has(['J1']), 'ジョーカー単体');
  assert.ok(!has(['s1-sin30', 's1-sin90']), '値のちがう組は出せない');
});

test('legalPlays：場が2枚なら2枚の組だけ（1枚・3枚の組は出せない）', () => {
  const field = { count: 2, rank: rankOf('s1-sin30'), allJoker: false };
  const plays = legalPlays(HAND, field);
  assert.ok(plays.length > 0);
  assert.ok(plays.every(p => p.cardIds.length === 2));
  assert.ok(plays.some(p => p.cardIds.includes('J1')), 'ジョーカー＋1枚で2枚');
  assert.equal(legalPlays(HAND, { count: 4, rank: 0, allJoker: false }).length, 0, '4枚の組が作れなければ空（パスになる）');
});

test('legalPlays：場より強く同じ枚数の組だけ（革命中は小さい値が強い）', () => {
  const field = { count: 1, rank: rankOf('s1-sin30'), allJoker: false };
  const ids = legalPlays(HAND, field).map(p => p.cardIds.join('+')).sort();
  // 同じ値（sin90 と tan45）は代表の1枚だけ数える
  assert.equal(ids.length, 2);
  assert.ok(ids.includes('J1'));
  assert.ok(ids.includes('s1-sin90') || ids.includes('s1-tan45'));
  const rev = legalPlays(HAND, field, true).map(p => p.cardIds.join('+'));
  assert.ok(rev.includes('s1-cos120'), '革命中は cos120°=-1/2 が 1/2 より強い');
  assert.ok(!rev.includes('s1-sin90'));
  assert.deepEqual(legalPlays(HAND, { count: 1, rank: 12, allJoker: true }), [], '全部ジョーカーの場には勝てない');
});

test('weakestPlay：いちばん弱い値、同じ強さなら枚数が多い方、ジョーカーは温存', () => {
  const best = weakestPlay(legalPlays(HAND, null));
  // いちばん弱いのは cos120°=-1/2。1枚だけ
  assert.deepEqual(best.cardIds, ['s1-cos120']);
  const hand2 = ['s1-sin30', 's1-cos60', 's1-sin90', 'J1'];
  assert.deepEqual(weakestPlay(legalPlays(hand2, null)).cardIds.slice().sort(), ['s1-cos60', 's1-sin30'], '同じ値はまとめて出す（ジョーカーは使わない）');
  assert.equal(weakestPlay([]), null);
});

test('chooseCpuMove：場が空のときは、いちばん弱い値をまとめて出す（パスしない）', () => {
  const g = fixedGame({ p1: ['s1-sin90'], c1: ['s1-sin90', 's1-tan45', 's1-sin30', 's1-cos60', 'J1'], c2: ['s1-cos0'] }, { firstSeat: 1 });
  const mv = chooseCpuMove(g, 'c1', { foulRate: 0 });
  assert.equal(mv.type, 'play');
  assert.equal(mv.foul, false);
  assert.deepEqual(mv.cardIds.slice().sort(), ['s1-cos60', 's1-sin30']);
  // 1枚しか持っていなくても、場が空なら必ず出す
  const g2 = fixedGame({ p1: ['s1-sin90'], c1: ['J1'], c2: ['s1-cos0'] }, { firstSeat: 1 });
  assert.equal(chooseCpuMove(g2, 'c1', { foulRate: 0 }).type, 'play');
});

test('chooseCpuMove：場より強く同じ枚数のうち、いちばん弱いものを出す', () => {
  let g = fixedGame({ p1: ['s1-sin30', 's1-sin45'], c1: ['s1-tan60', 's1-sin90', 's1-tan45', 's1-sin60'], c2: ['s1-cos0'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'p1', cardIds: ['s1-sin30'] });   // 場は 1/2
  const mv = chooseCpuMove(g, 'c1', { foulRate: 0 });
  assert.equal(mv.type, 'play');
  // 1/2 より強い：sin60=√3/2、tan45=1、sin90=1、tan60=√3 → いちばん弱いのは sin60
  assert.deepEqual(mv.cardIds, ['s1-sin60']);
  assert.ok(isLegal(mv.cardIds, { count: 1, rank: rankOf('s1-sin30'), allJoker: false }));
});

test('chooseCpuMove：出せる組がなければパス。最後の確認（lastCall）でもパス', () => {
  let g = fixedGame({ p1: ['s1-tan60', 's1-sin30'], c1: ['s1-sin30', 's1-cos120'], c2: ['s1-cos0'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'p1', cardIds: ['s1-tan60'] });   // 場は √3（最強）
  assert.deepEqual(chooseCpuMove(g, 'c1', { foulRate: 0 }), { type: 'pass' });
  assert.deepEqual(chooseCpuMove({ ...g, phase: 'lastCall' }, 'c1', { foulRate: 1, rng: () => 0 }), { type: 'pass' });
});

test('chooseCpuMove：反則の確率の内側なら反則、外側なら正当な出し', () => {
  const g = fixedGame({ p1: ['s1-sin90'], c1: HAND, c2: ['s1-cos0'] }, { firstSeat: 1 });
  const inside = chooseCpuMove(g, 'c1', { foulRate: 0.1, rng: () => 0.05 });
  assert.equal(inside.type, 'play');
  assert.equal(inside.foul, true);
  assert.ok(!isLegal(inside.cardIds, null), '反則の出しは rules.js が反則と判定する');
  const outside = chooseCpuMove(g, 'c1', { foulRate: 0.1, rng: () => 0.5 });
  assert.equal(outside.foul, false);
  assert.ok(isLegal(outside.cardIds, null));
  // 確率 0（なし）なら、乱数が 0 でも反則を出さない
  assert.equal(chooseCpuMove(g, 'c1', { foulRate: 0, rng: () => 0 }).foul, false);
  // ちょうど確率の境目（乱数 = 確率）は外側
  assert.equal(chooseCpuMove(g, 'c1', { foulRate: 0.1, rng: () => 0.1 }).foul, false);
});

test('foulPlays：値がそろっていない組・場より弱い組だけ（枚数違いは出せないので作らない）。すべて rules.js が反則と判定し、場と同じ枚数', () => {
  const field = { count: 2, rank: rankOf('s1-sin90'), allJoker: false };   // 場は 1 の2枚出し
  const fouls = foulPlays(HAND, field);
  assert.ok(fouls.length > 0);
  for (const ids of fouls) assert.ok(!isLegal(ids, field), ids.join(','));
  const reasons = new Set(fouls.map(ids => judgePlay(field, ids.map(C)).reason));
  assert.ok(reasons.has('mismatch') && reasons.has('weak'));
  assert.ok(fouls.every(ids => ids.length === 2), '場と同じ枚数（2枚）だけ');
  // 場が3枚・1枚のときも、場と同じ枚数の反則だけを作る
  for (const count of [1, 3]) {
    const f = { count, rank: rankOf('s1-sin90'), allJoker: false };
    const fl = foulPlays(HAND, f);
    assert.ok(fl.every(ids => ids.length === count && !isLegal(ids, f)), `場が${count}枚`);
  }
  assert.ok(foulPlays(HAND, { count: 3, rank: rankOf('s1-sin90'), allJoker: false }).some(ids => new Set(ids.map(i => C(i).rank)).size > 1), '3枚の値違いも作れる');
  // 1枚しかなく、場が空なら、わざと出せる反則はない（正当な出しになる）
  assert.deepEqual(foulPlays(['s1-sin30'], null), []);
  const g = fixedGame({ p1: ['s1-sin90'], c1: ['s1-sin30'], c2: ['s1-cos0'] }, { firstSeat: 1 });
  assert.equal(chooseCpuMove(g, 'c1', { foulRate: 1, rng: () => 0 }).foul, false);
});

test('chooseCpuMove：反則の出しは、ゲームの進行（game.js）で反則として記録される', () => {
  let g = fixedGame({ p1: ['s1-sin90'], c1: HAND, c2: ['s1-cos0'] }, { firstSeat: 1 });
  const mv = chooseCpuMove(g, 'c1', { foulRate: 1, rng: () => 0 });
  g = act(g, { type: 'play', pid: 'c1', cardIds: mv.cardIds });
  assert.equal(g.lastPlay.legal, false);
  assert.ok(g.lastPlay.reason);
});

test('cpuWantsChallenge：人間の反則には確率で返す。反則でないもの・CPU の出しには返さない', () => {
  const mk = cardIds => act(fixedGame({ p1: ['s1-sin30', 's1-sin90', 's1-tan60'], c1: ['s1-cos0'], c2: ['s1-cos120'] }, { firstSeat: 0 }), { type: 'play', pid: 'p1', cardIds });
  const foul = mk(['s1-sin30', 's1-sin90']);       // 値がそろっていない
  assert.equal(foul.lastPlay.legal, false);
  assert.equal(cpuWantsChallenge(foul, ['p1'], { rng: () => 0.5 }), true, '70% の内側');
  assert.equal(cpuWantsChallenge(foul, ['p1'], { rng: () => 0.7 }), false, '境目は外側');
  assert.equal(cpuWantsChallenge(foul, ['p1'], { rng: () => 0.9 }), false, '外側');
  assert.equal(cpuWantsChallenge(foul, ['p1'], { rng: () => 0, rate: 0 }), false, '確率0');
  assert.equal(cpuWantsChallenge(foul, ['c1'], { rng: () => 0 }), false, '人間の出しではない');
  const legal = mk(['s1-sin30']);
  let used = 0;
  assert.equal(cpuWantsChallenge(legal, ['p1'], { rng: () => { used++; return 0; } }), false, '反則でないものには返さない');
  assert.equal(used, 0, '反則でないときは乱数も使わない');
  // CPU 同士の出し（CPU の反則）にも、CPU はチャレンジしない
  let g = fixedGame({ p1: ['s1-sin90'], c1: ['s1-sin30', 's1-sin90'], c2: ['s1-cos0'] }, { firstSeat: 1 });
  g = act(g, { type: 'play', pid: 'c1', cardIds: ['s1-sin30', 's1-sin90'] });
  assert.equal(g.lastPlay.legal, false);
  assert.equal(cpuWantsChallenge(g, ['p1'], { rng: () => 0 }), false);
});

test('pickChallenger：出した本人以外の CPU（上がっていない人を優先）', () => {
  let g = fixedGame({ p1: ['s1-sin30', 's1-sin90'], c1: ['s1-cos0'], c2: ['s1-cos120'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'p1', cardIds: ['s1-sin30', 's1-sin90'] });
  assert.equal(pickChallenger(g, ['c1', 'c2']), 'c1');
  g.finished = ['c1'];
  assert.equal(pickChallenger(g, ['c1', 'c2']), 'c2');
  assert.equal(pickChallenger(g, []), null);
});

test('cpuDelay：ふつう1秒、人間の出しの直後は1.5秒、CPU の出しの直後は（反則かどうかに関係なく）3秒', () => {
  let g = fixedGame({ p1: ['s1-sin30', 's1-sin90', 's1-tan60'], c1: ['s1-sin30', 's1-sin90', 's1-cos0'], c2: ['s1-cos120'] }, { firstSeat: 0 });
  assert.equal(cpuDelay(g, ['p1']), 1000);
  g = act(g, { type: 'play', pid: 'p1', cardIds: ['s1-tan60'] });
  assert.equal(cpuDelay(g, ['p1']), 1500);
  g = act(g, { type: 'pass', pid: 'c1' });
  assert.equal(cpuDelay(g, ['p1']), 1000, '合法な出しのあとや、パスのあとはふつう');
  let h = fixedGame({ p1: ['s1-tan60'], c1: ['s1-sin30', 's1-sin90'], c2: ['s1-cos120'] }, { firstSeat: 1 });
  h = act(h, { type: 'play', pid: 'c1', cardIds: ['s1-sin30', 's1-sin90'] });   // CPU の反則
  assert.equal(cpuDelay(h, ['p1']), 3000);
  let k = fixedGame({ p1: ['s1-tan60'], c1: ['s1-sin30', 's1-cos120'], c2: ['s1-cos120'] }, { firstSeat: 1 });
  k = act(k, { type: 'play', pid: 'c1', cardIds: ['s1-sin30'] });   // CPU の正しい出し
  assert.equal(cpuDelay(k, ['p1']), 3000, '正しい出しのあとも同じ（待ち時間で反則が分からない）');
  assert.equal(cpuDelay(h, ['p1'], { think: 0, afterHuman: 0, afterCpu: 0 }), 0, 'テストでは0に差し替えられる');
});

test('カード交換：CPU（上位）は、手札のうち一番弱いカードを枚数ぶん渡す（ジョーカーは最後）', () => {
  const game = { hands: { c1: ['J1', 's1-tan60', 's1-cos180', 's1-sin30', 's1-tan120', 's1-tan135'] } };
  assert.deepEqual(chooseCpuGive(game, 'c1', 2), ['s1-tan120', 's1-cos180'], '-√3、つぎに -1（同じ強さはID順）');
  assert.deepEqual(chooseCpuGive(game, 'c1', 1), ['s1-tan120']);
  assert.deepEqual(chooseCpuGive({ hands: { c1: ['J1', 's1-tan60'] } }, 'c1', 2), ['s1-tan60', 'J1']);
  assert.equal(CPU_EXCHANGE_DELAY, 2500);
});
