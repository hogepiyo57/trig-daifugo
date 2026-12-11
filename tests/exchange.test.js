// 三角比大富豪 — カード交換（2ゲーム目から）と革命の持ち越しのテスト（game.js・cards.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardFromId, strongestCards, weakestCards, shuffle } from '../js/cards.js';
import { judgePlay } from '../js/rules.js';
import {
  createGame, applyAction, publicState, previousRanking, exchangePairs, privateExchange,
} from '../js/game.js';

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const playersOf = n => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
const deckOf = n => (n <= 3 ? 27 : 54);
const settingsOf = n => ({ maxPlayers: n, deckSize: deckOf(n), revolution: true });
/** 終わったことにした前のゲーム（順位 finished を決めて渡す） */
const finishedPrev = (players, finished) => ({ phase: 'finished', seats: players.map(p => ({ id: p.id, name: p.name })), finished });
const total = g => Object.values(g.hands).reduce((s, h) => s + h.length, 0);

// ---------- 組み合わせ ----------
test('交換の組：2〜5人で、1位・2位・最下位…が正しい組になる', () => {
  assert.deepEqual(exchangePairs(['a', 'b']), [{ rich: 'a', poor: 'b', count: 1 }]);
  assert.deepEqual(exchangePairs(['a', 'b', 'c']), [{ rich: 'a', poor: 'c', count: 1 }], '3人：2位は交換しない');
  assert.deepEqual(exchangePairs(['a', 'b', 'c', 'd']), [{ rich: 'a', poor: 'd', count: 2 }, { rich: 'b', poor: 'c', count: 1 }]);
  assert.deepEqual(exchangePairs(['a', 'b', 'c', 'd', 'e']), [{ rich: 'a', poor: 'e', count: 2 }, { rich: 'b', poor: 'd', count: 1 }], '5人：3位は交換しない');
});

test('createGame（prev あり）：下位の最強の札が上位へ移り、交換の場面から始まる。枚数の合計は配った枚数のまま', () => {
  for (const n of [2, 3, 4, 5]) {
    const players = playersOf(n);
    const ranking = shuffle(players.map(p => p.id), mulberry32(n));
    const g = createGame({ settings: settingsOf(n), players, rng: mulberry32(10 + n), prev: finishedPrev(players, ranking) });
    assert.equal(g.phase, 'exchange');
    assert.equal(g.turn, null, '交換中は手番が無い');
    assert.equal(g.firstTurn, ranking[n - 1], '交換のあとは前の最下位から');
    assert.equal(total(g), deckOf(n));
    const pairs = exchangePairs(ranking);
    assert.equal(g.exchange.pairs.length, pairs.length);
    // 配った直後の手札を同じ乱数で作り直して、移った札を確かめる
    const g0 = createGame({ settings: settingsOf(n), players, rng: mulberry32(10 + n), firstSeat: 0 });
    for (const p of g.exchange.pairs) {
      assert.deepEqual(p.taken, strongestCards(g0.hands[p.poor], p.count), '下位の最強の札');
      for (const id of p.taken) {
        assert.ok(g.hands[p.rich].includes(id) && !g.hands[p.poor].includes(id));
      }
      assert.deepEqual(g.hands[p.rich].slice(-p.count), p.taken, 'もらったカードは手札の右端');
      assert.equal(g.hands[p.rich].length, g0.hands[p.rich].length + p.count);
      assert.equal(g.hands[p.poor].length, g0.hands[p.poor].length - p.count);
      assert.equal(p.done, false);
    }
    for (const id of g.seats.map(s => s.id)) assert.deepEqual(g.revealed[id], [], '公開カードは空');
    assert.equal(g.revolution, false);
  }
});

// ---------- 強さの選び方 ----------
test('強い札の選び方：ジョーカー最優先、つぎに値の大きい順。同じ強さはカードIDの順', () => {
  assert.deepEqual(strongestCards(['s1-sin30', 'J2', 's1-tan60', 'J1'], 2), ['J1', 'J2'], 'ジョーカー2枚ならジョーカー');
  assert.deepEqual(strongestCards(['s1-sin30', 'J1', 's1-tan60'], 2), ['J1', 's1-tan60']);
  assert.deepEqual(strongestCards(['s1-sin30', 's1-tan60', 's1-cos0'], 1), ['s1-tan60'], '√3 がいちばん強い');
  // 1 が3種類（sin90・cos0・tan45）、2セット：同じ強さはID順
  assert.deepEqual(strongestCards(['s2-sin90', 's1-tan45', 's1-cos0', 's1-sin30'], 2), ['s1-cos0', 's1-tan45']);
  assert.deepEqual(strongestCards(['s2-cos0', 's1-cos0'], 1), ['s1-cos0']);
  // 入れる順が違っても同じ結果
  assert.deepEqual(strongestCards(['s1-cos0', 's2-sin90', 's1-sin30', 's1-tan45'], 2), ['s1-cos0', 's1-tan45']);
  // 弱い札：値の小さい順、ジョーカーは最後
  assert.deepEqual(weakestCards(['J1', 's1-tan60', 's1-tan120', 's1-cos180', 's1-tan135'], 2), ['s1-tan120', 's1-cos180']);
  assert.deepEqual(weakestCards(['J1', 's1-tan60'], 2), ['s1-tan60', 'J1']);
});

test('createGame：下位がジョーカーを持っていれば、ジョーカーが先に移る（2枚の交換）', () => {
  const players = playersOf(4);
  const ranking = ['p0', 'p1', 'p2', 'p3'];
  for (let seed = 1; seed <= 60; seed++) {
    const g0 = createGame({ settings: settingsOf(4), players, rng: mulberry32(seed), firstSeat: 0 });
    const g = createGame({ settings: settingsOf(4), players, rng: mulberry32(seed), prev: finishedPrev(players, ranking) });
    const poorHand = g0.hands.p3.map(cardFromId);
    const jokers = poorHand.filter(c => c.joker).map(c => c.id).sort();
    const pair = g.exchange.pairs[0];
    assert.equal(pair.rich, 'p0');
    assert.deepEqual(pair.taken.slice(0, jokers.length), jokers.slice(0, 2), `seed ${seed}`);
    const maxRank = Math.max(...poorHand.filter(c => !c.joker).map(c => c.rank));
    if (jokers.length === 0) assert.equal(cardFromId(pair.taken[0]).rank, maxRank);
  }
});

// ---------- 渡す札の検証 ----------
function fourPlayerExchange() {
  const players = playersOf(4);
  const g = createGame({ settings: settingsOf(4), players, rng: mulberry32(3), prev: finishedPrev(players, ['p0', 'p1', 'p2', 'p3']) });
  return g;
}

test('give の検証：枚数違い・手札にない札・他人の札・組でない人・下位の人・二重の give は拒否され、状態は変わらない', () => {
  const g = fourPlayerExchange();
  const snap = JSON.stringify(g);
  const err = a => applyAction(g, a).error;
  assert.match(err({ type: 'give', pid: 'p0', cardIds: [g.hands.p0[0]] }), /2枚/, '枚数が少ない');
  assert.match(err({ type: 'give', pid: 'p0', cardIds: g.hands.p0.slice(0, 3) }), /2枚/, '枚数が多い');
  assert.equal(err({ type: 'give', pid: 'p0', cardIds: [g.hands.p0[0], g.hands.p0[0]] }), '同じカードが重なっています');
  assert.equal(err({ type: 'give', pid: 'p0', cardIds: [g.hands.p0[0], g.hands.p1[0]] }), '手札にないカードです', '他人の札');
  assert.equal(err({ type: 'give', pid: 'p0', cardIds: [g.hands.p0[0], 's9-sin30'] }), '手札にないカードです');
  assert.equal(err({ type: 'give', pid: 'p0', cardIds: [g.hands.p0[0], 5] }), '手札にないカードです');
  assert.equal(err({ type: 'give', pid: 'p0', cardIds: 'x' }), '渡すカードを2枚選んでください');
  assert.equal(err({ type: 'give', pid: 'p3', cardIds: g.hands.p3.slice(0, 2) }), 'あなたが渡すカードはありません', '下位の人');
  assert.equal(err({ type: 'give', pid: 'p2', cardIds: g.hands.p2.slice(0, 1) }), 'あなたが渡すカードはありません');
  assert.equal(err({ type: 'give', pid: 'zz', cardIds: [] }), 'あなたが渡すカードはありません', '参加者でない人');
  // 交換中は出す・パス・チャレンジもできない
  assert.ok(err({ type: 'play', pid: 'p3', cardIds: [g.hands.p3[0]] }));
  assert.ok(err({ type: 'pass', pid: 'p3' }));
  assert.ok(err({ type: 'challenge', pid: 'p1', playId: 1 }));
  assert.equal(JSON.stringify(g), snap, '拒否で状態は変わらない');
  // 1回目は通り、二重の give は拒否
  const ids = g.hands.p0.slice(0, 2);
  const g1 = applyAction(g, { type: 'give', pid: 'p0', cardIds: ids }).state;
  assert.equal(applyAction(g1, { type: 'give', pid: 'p0', cardIds: g1.hands.p0.slice(0, 2) }).error, 'もう渡しました');
  assert.equal(g1.phase, 'exchange', 'まだ2位⇄3位が済んでいない');
  // 交換が終わったあとの give も拒否
  const g2 = applyAction(g1, { type: 'give', pid: 'p1', cardIds: [g1.hands.p1[0]] }).state;
  assert.equal(g2.phase, 'playing');
  assert.equal(applyAction(g2, { type: 'give', pid: 'p1', cardIds: [g2.hands.p1[0]] }).error, 'いまはカードを渡せません');
});

test('give：もらったカードも渡せる。全員が渡したら本番が始まり、最初の手番は前の最下位', () => {
  const g = fourPlayerExchange();
  const before = Object.fromEntries(Object.entries(g.hands).map(([k, v]) => [k, v.length]));
  const p0pair = g.exchange.pairs[0];
  // 1位は、もらったカード（強い札）をそのまま返す
  let s = applyAction(g, { type: 'give', pid: 'p0', cardIds: p0pair.taken }).state;
  assert.deepEqual(s.hands.p3.slice(-2), p0pair.taken, '渡したカードは相手の手札の右端に入る');
  assert.deepEqual(privateExchange(s, 'p0'), { got: p0pair.taken, gave: p0pair.taken });
  assert.deepEqual(privateExchange(s, 'p3'), { got: p0pair.taken, gave: p0pair.taken });
  assert.equal(privateExchange(s, 'p1').gave.length, 0, '2位はまだ渡していない');
  s = applyAction(s, { type: 'give', pid: 'p1', cardIds: [s.hands.p1[0]] }).state;
  assert.equal(s.phase, 'playing');
  assert.equal(s.turn, 'p3', '前の最下位が最初に出す');
  assert.equal(s.notice.type, 'exchanged');
  assert.equal(privateExchange(s, 'p0'), null, '本番では交換の中身は出さない');
  assert.equal(publicState(s).exchange, null);
  // 枚数は、配った直後から変わらない（上位は もらった＋渡した で差し引き0）
  const after0 = createGame({ settings: settingsOf(4), players: playersOf(4), rng: mulberry32(3), firstSeat: 0 });
  for (const id of ['p0', 'p1', 'p2', 'p3']) assert.equal(s.hands[id].length, after0.hands[id].length, id);
  assert.equal(total(s), 54);
  assert.ok(before);
  for (const id of ['p0', 'p1', 'p2', 'p3']) assert.deepEqual(s.revealed[id], [], '交換で動いた札は公開扱いにならない');
  // 本番はふつうに進む
  assert.equal(applyAction(s, { type: 'play', pid: 'p3', cardIds: [s.hands.p3[0]] }).error, null);
});

test('pub：交換の組・済んだかだけを載せ、手札やカードIDは載せない', () => {
  const g = fourPlayerExchange();
  const pub = publicState(g);
  assert.equal(pub.phase, 'exchange');
  assert.deepEqual(pub.exchange, { pairs: [{ rich: 'p0', poor: 'p3', count: 2, done: false }, { rich: 'p1', poor: 'p2', count: 1, done: false }] });
  const text = JSON.stringify(pub);
  for (const ids of Object.values(g.hands)) for (const id of ids) assert.ok(!text.includes(`"${id}"`), `${id} が pub に載っている`);
  assert.equal(pub.hands, undefined);
  const s = applyAction(g, { type: 'give', pid: 'p0', cardIds: g.hands.p0.slice(0, 2) }).state;
  assert.equal(publicState(s).exchange.pairs[0].done, true);
  const text2 = JSON.stringify(publicState(s));
  for (const ids of Object.values(s.hands)) for (const id of ids) assert.ok(!text2.includes(`"${id}"`));
});

// ---------- 例外 ----------
test('例外：1ゲーム目・メンバーが変わった・順位が不明なときは交換なし。最初の手番はランダム（firstSeat / 乱数）', () => {
  const p4 = playersOf(4);
  const g1 = createGame({ settings: settingsOf(4), players: p4, rng: mulberry32(1), firstSeat: 2 });
  assert.equal(g1.phase, 'playing');
  assert.equal(g1.turn, 'p2');
  assert.equal(g1.exchange, null);
  // 前のゲームの4人から1人抜けて3人（p3 が最下位で抜けた／最下位が残っていても）
  const prev = finishedPrev(p4, ['p0', 'p1', 'p2', 'p3']);
  const p3 = p4.slice(0, 3);
  const g2 = createGame({ settings: settingsOf(3), players: p3, rng: () => 0.01, prev });
  assert.equal(g2.phase, 'playing');
  assert.equal(g2.turn, 'p0', '乱数で決まる（0.01 → 先頭の席）');
  const p3b = [p4[0], p4[2], p4[3]];
  const g3 = createGame({ settings: settingsOf(3), players: p3b, rng: () => 0.01, prev });
  assert.equal(g3.phase, 'playing', '最下位が残っていても、メンバーが変わったので交換なし');
  assert.equal(g3.turn, 'p0', '最初の手番はランダム（最下位の p3 ではない）');
  // 2人抜けて2人になった
  const g4 = createGame({ settings: settingsOf(2), players: p4.slice(0, 2), rng: () => 0.99, prev });
  assert.equal(g4.phase, 'playing');
  assert.equal(g4.turn, 'p1');
  // 順位が不明（途中・欠け・重複）
  assert.equal(previousRanking({ ...prev, phase: 'playing' }, p4), null);
  assert.equal(previousRanking({ ...prev, finished: ['p0', 'p1', 'p2'] }, p4), null);
  assert.equal(previousRanking({ ...prev, finished: ['p0', 'p1', 'p2', 'p2'] }, p4), null);
  assert.equal(previousRanking(null, p4), null);
  assert.deepEqual(previousRanking(prev, p4), ['p0', 'p1', 'p2', 'p3']);
  // 人が入れ替わった（同じ人数でも別の人）
  const swapped = [...p4.slice(0, 3), { id: 'x', name: 'X' }];
  assert.equal(createGame({ settings: settingsOf(4), players: swapped, rng: mulberry32(2), prev }).phase, 'playing');
});

test('革命・公開カードは新しいゲームに持ち越さない（交換ありでも）', () => {
  const players = playersOf(3);
  const prev = { ...finishedPrev(players, ['p1', 'p2', 'p0']), revolution: true, revealed: { p0: ['s1-sin30'], p1: [], p2: [] } };
  const g = createGame({ settings: settingsOf(3), players, rng: mulberry32(9), prev });
  assert.equal(g.phase, 'exchange');
  assert.equal(g.revolution, false);
  assert.deepEqual(g.revealed, { p0: [], p1: [], p2: [] });
  assert.equal(g.firstTurn, 'p0');
  assert.deepEqual(g.exchange.pairs.map(p => [p.rich, p.poor, p.count]), [['p1', 'p0', 1]]);
});

// ---------- ランダム通し ----------
function randomTurnAction(g, rng) {
  const pid = g.turn;
  const hand = g.hands[pid];
  if (g.phase === 'lastCall') return { type: 'pass', pid };
  if (g.field && rng() < 0.25) return { type: 'pass', pid };
  if (rng() < 0.15) {
    const n = g.field ? g.field.count : 1;
    if (hand.length >= n) return { type: 'play', pid, cardIds: shuffle(hand, rng).slice(0, n) };
  }
  const field = g.field ? { count: g.field.count, rank: g.field.rank, allJoker: g.field.allJoker } : null;
  const groups = {};
  for (const id of hand) { const c = cardFromId(id); (groups[c.joker ? 'J' : c.rank] ||= []).push(id); }
  const sets = [];
  for (const ids of Object.values(groups)) for (let k = 1; k <= Math.min(4, ids.length); k++) sets.push(ids.slice(0, k));
  const ok = sets.filter(ids => (!field || ids.length === field.count) && judgePlay(field, ids.map(cardFromId), { revolution: g.revolution }).legal);
  if (ok.length) return { type: 'play', pid, cardIds: ok[Math.floor(rng() * ok.length)] };
  if (g.field) return { type: 'pass', pid };
  return { type: 'play', pid, cardIds: [hand[0]] };
}

function playOut(g, rng) {
  for (let step = 0; step < 5000 && g.phase !== 'finished'; step++) {
    if (g.lastPlay?.status === 'open' && rng() < 0.3) {
      const others = g.seats.map(p => p.id).filter(id => id !== g.lastPlay.by);
      const r = applyAction(g, { type: 'challenge', pid: others[Math.floor(rng() * others.length)], playId: g.lastPlay.playId });
      assert.equal(r.error, null, r.error);
      g = r.state;
      continue;
    }
    const r = applyAction(g, randomTurnAction(g, rng));
    assert.equal(r.error, null, r.error);
    g = r.state;
  }
  assert.equal(g.phase, 'finished', '終わらない');
  return g;
}

test('ランダム通し：2〜5人で3ゲーム連続（もう一度 → 交換 → 本番 → 終了）がハングせず完走する', () => {
  for (let seed = 1; seed <= 80; seed++) {
    const rng = mulberry32(seed);
    const n = 2 + (seed % 4);
    const players = playersOf(n);
    let g = createGame({ settings: settingsOf(n), players, rng });
    g = playOut(g, rng);
    for (let round = 2; round <= 3; round++) {
      const prev = g;
      g = createGame({ settings: settingsOf(n), players, rng, prev });
      assert.equal(g.phase, 'exchange', `seed ${seed} round ${round}`);
      assert.equal(total(g), deckOf(n));
      // ときどき不正な give を混ぜる（拒否されて状態が変わらない）
      for (let guard = 0; g.phase === 'exchange'; guard++) {
        assert.ok(guard < 50, '交換が終わらない');
        const p = g.exchange.pairs.find(x => !x.done);
        if (rng() < 0.3) {
          const bad = applyAction(g, { type: 'give', pid: p.poor, cardIds: g.hands[p.poor].slice(0, p.count) });
          assert.ok(bad.error);
          assert.equal(bad.state, g);
        }
        const ids = shuffle(g.hands[p.rich], rng).slice(0, p.count);
        const r = applyAction(g, { type: 'give', pid: p.rich, cardIds: ids });
        assert.equal(r.error, null, r.error);
        g = r.state;
        assert.equal(total(g), deckOf(n));
      }
      assert.equal(g.turn, prev.finished[n - 1], '最初の手番は前の最下位');
      assert.equal(g.revolution, false);
      for (const id of players.map(p => p.id)) assert.deepEqual(g.revealed[id], []);
      g = playOut(g, rng);
      assert.equal(new Set(g.finished).size, n);
    }
  }
});
