// 三角比大富豪 — ルールと進行のテスト（node --test tests/）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeDeck, makeSet, cardFromId, valueOf, compareValues, rankValue, valueText, RANK_COUNT, MAX_RANK, ZERO_RANK,
  shuffle, deal, cardExplainText,
} from '../js/cards.js';
import { judgePlay, evaluatePlay, REASONS } from '../js/rules.js';
import { createGame, applyAction, publicState, handOf, canChallenge, normalizeSettings } from '../js/game.js';

const C = id => cardFromId(id);
const cs = (...ids) => ids.map(C);
const rankOf = (f, a) => C(`s1-${f}${a}`).rank;

// 決まった手札でゲームを作る補助
function fixedGame(hands, opts = {}) {
  const players = Object.keys(hands).map(id => ({ id, name: id.toUpperCase() }));
  const g = createGame({ settings: { deckSize: 54, maxPlayers: 5, revolution: true, ...opts.settings }, players, firstSeat: 0, rng: () => 0.5 });
  for (const id of Object.keys(hands)) { g.hands[id] = hands[id].slice(); g.revealed[id] = []; }
  return g;
}
function act(g, a) {
  const r = applyAction(g, a);
  if (r.error) throw new Error(r.error);
  return r.state;
}
const err = (g, a) => applyAction(g, a).error;

// ---------- カード ----------
test('27枚と54枚の枚数と内訳', () => {
  const d27 = makeDeck(27), d54 = makeDeck(54);
  assert.equal(d27.length, 27);
  assert.equal(d54.length, 54);
  assert.equal(d27.filter(c => c.joker).length, 1);
  assert.equal(d54.filter(c => c.joker).length, 2);
  assert.equal(makeSet(1).length, 26);
  for (const f of ['sin', 'cos', 'tan']) {
    assert.equal(d27.filter(c => !c.joker && c.func === f).length, f === 'tan' ? 8 : 9);
    assert.equal(d54.filter(c => !c.joker && c.func === f).length, f === 'tan' ? 16 : 18);
  }
  assert.ok(!makeSet(1).some(c => c.func === 'tan' && c.angle === 90));
  assert.equal(new Set(d54.map(c => c.id)).size, 54, 'IDは一意');
});

test('13段階の強さ順（最弱 -√3 = tan120°、最強 √3 = tan60°）', () => {
  assert.equal(RANK_COUNT, 13);
  assert.equal(rankOf('tan', 120), 0);
  assert.equal(rankOf('tan', 60), MAX_RANK);
  const order = ['−√3', '−1', '−√3/2', '−√2/2', '−√3/3', '−1/2', '0', '1/2', '√3/3', '√2/2', '√3/2', '1', '√3'];
  assert.deepEqual(order, Array.from({ length: 13 }, (_, r) => valueText(rankValue(r))));
  for (let r = 0; r < 12; r++) assert.ok(compareValues(rankValue(r), rankValue(r + 1)) < 0);
});

test('同値グループの枚数', () => {
  const set = makeSet(1);
  const ids = r => set.filter(c => c.rank === r).map(c => `${c.func}${c.angle}`).sort();
  assert.deepEqual(ids(ZERO_RANK), ['cos90', 'sin0', 'sin180', 'tan0', 'tan180']);
  assert.deepEqual(ids(rankOf('sin', 90)), ['cos0', 'sin90', 'tan45']);
  assert.deepEqual(ids(rankOf('cos', 180)), ['cos180', 'tan135']);
  assert.deepEqual(ids(rankOf('sin', 30)), ['cos60', 'sin150', 'sin30']);
  assert.equal(C('s1-sin30').rank, C('s2-cos60').rank);
});

test('正確な値と説明文', () => {
  assert.equal(compareValues(valueOf('tan', 30), valueOf('tan', 150)) > 0, true);
  assert.equal(compareValues(valueOf('sin', 45), valueOf('cos', 45)), 0);
  assert.equal(cardExplainText(C('s1-cos120')), 'cos120° = −1/2');
  assert.equal(cardExplainText(C('s1-tan30')), 'tan30° = √3/3');
});

test('シャッフルと配札（余りは先頭の席から）', () => {
  const d = shuffle(makeDeck(54));
  assert.equal(d.length, 54);
  const h = deal(d, 4);
  assert.deepEqual(h.map(x => x.length), [14, 14, 13, 13]);
  assert.deepEqual(deal(makeDeck(27), 2).map(x => x.length), [14, 13]);
  assert.deepEqual(deal(makeDeck(54), 5).map(x => x.length), [11, 11, 11, 11, 10]);
});

// ---------- 判定 ----------
const F = (ids, rev = false) => { const e = evaluatePlay(cs(...ids), rev); return { count: e.count, rank: e.rank, allJoker: e.allJoker }; };

test('同値の判定', () => {
  assert.equal(judgePlay(null, cs('s1-sin30', 's1-cos60', 's2-sin150')).legal, true);
  const j = judgePlay(null, cs('s1-sin30', 's1-sin45'));
  assert.equal(j.legal, false);
  assert.equal(j.reason, 'mismatch');
});

test('弱い反則（枚数違いは反則ではなく、出せない）', () => {
  const field = F(['s1-sin30', 's1-cos60']);
  assert.equal(judgePlay(field, cs('s1-tan0', 's1-sin0')).reason, 'weak');
  assert.equal(judgePlay(field, cs('s1-sin30', 's2-sin30')).reason, 'weak', '同じ値は弱い扱い');
  assert.equal(judgePlay(field, cs('s1-sin90', 's1-cos0')).legal, true);
  // 優先順: 同値でない > 弱い
  assert.equal(judgePlay(field, cs('s1-tan120', 's1-sin0')).reason, 'mismatch');
  assert.ok(!('count' in REASONS), '「枚数違い」の反則理由は廃止（出す前に断る）');
});

test('ジョーカーは他のカードの値に合わせる／全部ジョーカーは最強', () => {
  const e = evaluatePlay(cs('s1-sin60', 'J1'));
  assert.equal(e.sameValue, true);
  assert.equal(e.rank, rankOf('sin', 60));
  const field = F(['s1-sin45', 's1-cos45']);
  assert.equal(judgePlay(field, cs('s1-sin60', 'J1')).legal, true);
  assert.equal(judgePlay(field, cs('J1', 'J2')).legal, true);
  // ジョーカー単体は最強の1枚にも勝つ
  assert.equal(judgePlay(F(['s1-tan60']), cs('J1')).legal, true);
  // ジョーカー単体の場には誰も勝てない
  assert.equal(judgePlay(F(['J1']), cs('s1-tan60')).reason, 'weak');
  // 革命中でもジョーカー単体は勝つ
  assert.equal(judgePlay(F(['s1-tan120'], true), cs('J1'), { revolution: true }).legal, true);
});

test('革命中は小さい値が強い', () => {
  const field = F(['s1-sin30']);
  assert.equal(judgePlay(field, cs('s1-tan120'), { revolution: true }).legal, true);
  assert.equal(judgePlay(field, cs('s1-tan60'), { revolution: true }).reason, 'weak');
});

// ---------- 進行 ----------
test('値0のカードを出しても場は流れない（0切りは廃止。0はふつうの強さのカード）', () => {
  let g = fixedGame({ a: ['s1-sin0', 's1-sin30', 's1-cos30'], b: ['s1-tan60', 's1-cos0'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin0'] });
  assert.ok(g.field);
  assert.equal(g.field.rank, rankOf('sin', 0));
  assert.equal(g.turn, 'b');
  assert.equal(g.notice, null);
});

test('設定：古い zeroCut が入っていても無視する（新しい設定には含めない）', () => {
  const st = normalizeSettings({ maxPlayers: 3, hint: 'value', zeroCut: true, revolution: false });
  assert.ok(!('zeroCut' in st));
  assert.equal(st.revolution, false);
  assert.ok(!('zeroCut' in normalizeSettings({})));
  const g = createGame({ settings: { maxPlayers: 3, zeroCut: false }, players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }] });
  assert.ok(!('zeroCut' in g.settings));
});

test('革命：4枚で逆転、もう一度4枚で戻る', () => {
  let g = fixedGame({ a: ['s1-sin90', 's1-cos0', 's1-tan45', 's2-sin90', 's1-sin30'], b: ['s1-cos120', 's1-tan120', 's2-cos120', 's1-sin150', 's2-cos60', 's2-sin150', 's1-cos60', 's1-tan60'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin90', 's1-cos0', 's1-tan45', 's2-sin90'] });
  assert.equal(g.revolution, true);
  // b は 1/2 の4枚（革命中は 1/2 < 1 なので強い）
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin150', 's2-cos60', 's2-sin150', 's1-cos60'] });
  assert.equal(g.lastPlay.legal, true);
  assert.equal(g.revolution, false);
});

test('0の4枚出しは、ふつうの革命（場は流れない）', () => {
  let g = fixedGame({ a: ['s1-sin0', 's1-cos90', 's1-tan0', 's1-tan180', 's1-sin30'], b: ['s1-tan60'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin0', 's1-cos90', 's1-tan0', 's1-tan180'] });
  assert.equal(g.revolution, true);
  assert.ok(g.field);
  assert.equal(g.field.count, 4);
  assert.equal(g.turn, 'b');
  assert.equal(g.notice.type, 'revolution');
});

test('革命オフなら、同値4枚でも強弱は逆にならない', () => {
  let g = fixedGame({ a: ['s1-sin0', 's1-cos90', 's1-tan0', 's1-tan180', 's1-sin30'], b: ['s1-tan60'] }, { settings: { revolution: false } });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin0', 's1-cos90', 's1-tan0', 's1-tan180'] });
  assert.equal(g.revolution, false);
});

// ---------- 枚数の縛り ----------
test('枚数の縛り：場が1枚なら1枚だけ。2枚・0枚は断られ、状態は変わらない', () => {
  let g = fixedGame({ a: ['s1-sin30', 's1-sin45'], b: ['s1-sin60', 's2-sin60', 's1-cos30'], c: ['s1-cos0'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30'] });
  const before = JSON.stringify(g);
  for (const ids of [['s1-sin60', 's2-sin60'], ['s1-sin60', 's2-sin60', 's1-cos30'], []]) {
    const r = applyAction(g, { type: 'play', pid: 'b', cardIds: ids });
    assert.ok(r.error, `${ids.length}枚は断られる`);
    assert.equal(JSON.stringify(r.state), before, '断られたら状態は変わらない（手番・手札・場）');
  }
  assert.match(err(g, { type: 'play', pid: 'b', cardIds: ['s1-sin60', 's2-sin60'] }), /場と同じ枚数（1枚）/);
  const ok = applyAction(g, { type: 'play', pid: 'b', cardIds: ['s1-sin60'] });
  assert.equal(ok.error, null);
  assert.equal(ok.state.field.count, 1);
});

test('枚数の縛り：場が2枚なら2枚だけ。1枚・3枚は断られる', () => {
  let g = fixedGame({ a: ['s1-sin30', 's2-sin30', 's1-tan45'], b: ['s1-sin60', 's2-sin60', 's1-cos30', 's1-cos0'], c: ['s1-cos150'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30', 's2-sin30'] });
  const before = JSON.stringify(g);
  for (const ids of [['s1-sin60'], ['s1-sin60', 's2-sin60', 's1-cos30']]) {
    const r = applyAction(g, { type: 'play', pid: 'b', cardIds: ids });
    assert.ok(r.error);
    assert.match(r.error, /場と同じ枚数（2枚）/);
    assert.equal(JSON.stringify(r.state), before);
  }
  // 値がそろっていない・弱い、は出せる（チャレンジの対象）
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin60', 's1-cos0'] });
  assert.equal(g.lastPlay.legal, false);
  assert.equal(g.lastPlay.reason, 'mismatch');
});

test('枚数の縛り：場が空なら1〜4枚が通る（親）。5枚は断られる', () => {
  for (const n of [1, 2, 3, 4]) {
    const g = fixedGame({ a: ['s1-sin30', 's2-sin30', 's1-cos60', 's2-cos60', 's1-tan0'], b: ['s1-tan60'] });
    const ids = ['s1-sin30', 's2-sin30', 's1-cos60', 's2-cos60'].slice(0, n);
    const r = applyAction(g, { type: 'play', pid: 'a', cardIds: ids });
    assert.equal(r.error, null, `${n}枚`);
    assert.equal(r.state.field.count, n);
  }
  const g = fixedGame({ a: ['s1-sin30', 's2-sin30', 's1-cos60', 's2-cos60', 's1-tan0'], b: ['s1-tan60'] });
  assert.ok(err(g, { type: 'play', pid: 'a', cardIds: g.hands.a }));
});

test('枚数の縛り：パスは今までどおり。ジョーカーも枚数に数える。流れたあとは親に戻る', () => {
  let g = fixedGame({ a: ['s1-sin30', 's2-sin30', 's1-cos0'], b: ['J1', 's1-tan0', 's1-cos30'], c: ['s1-cos150', 's2-cos150'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30', 's2-sin30'] });
  assert.ok(err(g, { type: 'play', pid: 'b', cardIds: ['J1'] }), 'ジョーカー1枚は2枚の場には出せない');
  g = act(g, { type: 'play', pid: 'b', cardIds: ['J1', 's1-cos30'] });
  assert.equal(g.lastPlay.legal, true);
  g = act(g, { type: 'pass', pid: 'c' });
  g = act(g, { type: 'pass', pid: 'a' });
  assert.equal(g.field, null);
  assert.equal(g.turn, 'b');
  const r = applyAction(g, { type: 'play', pid: 'b', cardIds: ['s1-tan0'] });
  assert.equal(r.error, null, '場が流れたら1枚でも出せる');
});

test('全員パスで場が流れ、最後に出した人から', () => {
  let g = fixedGame({ a: ['s1-tan60', 's1-sin30'], b: ['s1-sin0', 's1-sin45'], c: ['s1-cos0', 's1-cos45'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-tan60'] });
  g = act(g, { type: 'pass', pid: 'b' });
  g = act(g, { type: 'pass', pid: 'c' });
  assert.equal(g.field, null);
  assert.equal(g.turn, 'a');
  assert.ok(err(g, { type: 'pass', pid: 'a' }), '場が空ならパスできない');
});

test('上がった人は抜けて順位が決まる', () => {
  let g = fixedGame({ a: ['s1-tan60'], b: ['s1-sin0', 's1-sin45'], c: ['s1-cos150', 's1-cos45'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-tan60'] });
  assert.deepEqual(g.finished, ['a']);
  g = act(g, { type: 'pass', pid: 'b' });
  g = act(g, { type: 'pass', pid: 'c' });
  // a が上がっているので次の b から
  assert.equal(g.field, null);
  assert.equal(g.turn, 'b');
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin45'] });
  g = act(g, { type: 'pass', pid: 'c' });
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin0'] }); // 場が流れた直後の親として出して b 上がり
  assert.equal(g.phase, 'lastCall');
  g = act(g, { type: 'pass', pid: 'c' });
  assert.equal(g.phase, 'finished');
  const pub = publicState(g);
  assert.deepEqual(pub.standings.map(x => [x.id, x.title]), [['a', '大富豪'], ['b', '平民'], ['c', '大貧民']]);
});

// ---------- チャレンジ ----------
test('チャレンジ成功：手札に戻り、手番が戻り、公開になる（ジョーカー含む）', () => {
  let g = fixedGame({ a: ['J1', 's1-tan0', 's1-sin30', 's2-sin30', 's1-tan60', 's2-tan60'], b: ['s1-sin60', 's2-sin60', 's1-cos60'], c: ['s1-cos0', 's1-cos30'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30', 's2-sin30'] });
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin60', 's2-sin60'] });
  g = act(g, { type: 'pass', pid: 'c' });
  const before = JSON.parse(JSON.stringify(g));
  g = act(g, { type: 'play', pid: 'a', cardIds: ['J1', 's1-tan0'] }); // 場より弱い反則（場は2枚）
  assert.equal(g.lastPlay.legal, false);
  g = act(g, { type: 'challenge', pid: 'c', playId: g.lastPlay.playId });
  assert.equal(g.event.success, true);
  assert.equal(g.event.reason, 'weak');
  assert.equal(g.turn, 'a');
  assert.ok(g.hands.a.includes('J1') && g.hands.a.includes('s1-tan0'));
  assert.deepEqual([...g.revealed.a].sort(), ['J1', 's1-tan0']);
  assert.deepEqual(g.field, before.field, '場は出す前に戻る');
  assert.deepEqual(g.passed, before.passed);
  // 判定済みの出しには二度とチャレンジできない
  assert.ok(err(g, { type: 'challenge', pid: 'b', playId: g.lastPlay.playId }));
  // 公開カードを出したら公開が外れる
  g = act(g, { type: 'play', pid: 'a', cardIds: ['J1', 's1-tan60'] });
  assert.deepEqual(g.revealed.a, ['s1-tan0']);
});

test('チャレンジ成功で革命の効果も取り消す', () => {
  let g = fixedGame({
    a: ['s1-sin60', 's2-sin60', 's1-cos30', 's2-cos30', 's1-sin30'],
    b: ['s1-sin90', 's1-cos0', 's1-tan45', 's2-sin90', 's1-tan60'],
    c: ['s1-cos150', 's2-cos150'],
  });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin60', 's2-sin60', 's1-cos30', 's2-cos30'] });
  assert.equal(g.revolution, true);
  // b が、革命中なのに弱い（大きい）値の4枚を出す反則。同値4枚なので革命が戻ってしまう
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin90', 's1-cos0', 's1-tan45', 's2-sin90'] });
  assert.equal(g.lastPlay.legal, false);
  assert.equal(g.revolution, false);
  g = act(g, { type: 'challenge', pid: 'c', playId: g.lastPlay.playId });
  assert.equal(g.event.success, true);
  assert.equal(g.revolution, true, '革命も出す前に戻る');
  assert.equal(g.field.by, 'a');
  assert.equal(g.turn, 'b');
});

test('チャレンジ失敗：チャレンジした人は次の手番が1回休み', () => {
  let g = fixedGame({ a: ['s1-sin30', 's1-sin45', 's1-sin60'], b: ['s1-tan0', 's1-tan30', 's1-cos0'], c: ['s1-cos150', 's1-cos30', 's1-tan60'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30'] });
  g = act(g, { type: 'challenge', pid: 'c', playId: 1 }); // 合法なので失敗
  assert.equal(g.event.success, false);
  assert.equal(g.skip.c, true);
  const handC = g.hands.c.length;
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-cos0'] });
  // c は休み → a の番
  assert.equal(g.turn, 'a');
  assert.equal(g.hands.c.length, handC);
  assert.ok(!g.passed.c, '休みはパス扱いではない（場が流れるまで休むわけではない）');
  assert.ok(!g.skip.c);
  // a がパスすると、場は b に戻って流れる。c は1回飛ばされただけで、次の場では出せる
  g = act(g, { type: 'pass', pid: 'a' });
  assert.equal(g.field, null);
  assert.equal(g.turn, 'b');
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-tan30'] });
  assert.equal(g.turn, 'c');
});

test('チャレンジ失敗：いま自分の番ならこの番が休み', () => {
  let g = fixedGame({ a: ['s1-sin30', 's1-sin45'], b: ['s1-tan0', 's1-cos0'], c: ['s1-cos30', 's1-tan60'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30'] });
  g = act(g, { type: 'challenge', pid: 'b', playId: 1 });
  assert.equal(g.turn, 'c');
  assert.ok(!g.passed.b, '休みはパス扱いではない');
});

test('古い出しIDは無効・同じ出しの二重チャレンジ不可・自分の出しは不可', () => {
  let g = fixedGame({ a: ['s1-sin30', 's1-sin45', 's1-tan0'], b: ['s1-sin60', 's1-cos0'], c: ['s1-cos30', 's1-tan60'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin45'] });
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin60'] });
  assert.ok(err(g, { type: 'challenge', pid: 'c', playId: 1 }), '古い出し');
  assert.ok(err(g, { type: 'challenge', pid: 'b', playId: 2 }), '自分の出し');
  // c が反則（弱い）を出す
  g = act(g, { type: 'play', pid: 'c', cardIds: ['s1-cos30'] });
  const pid = g.lastPlay.playId;
  const r1 = applyAction(g, { type: 'challenge', pid: 'a', playId: pid });
  assert.equal(r1.error, null);
  assert.ok(err(r1.state, { type: 'challenge', pid: 'b', playId: pid }), '二重チャレンジは無効');
});

test('場が空で対象の出しがないときはチャレンジできない', () => {
  const g = fixedGame({ a: ['s1-sin30'], b: ['s1-sin60'] });
  assert.equal(canChallenge(publicState(g), 'b'), false);
  assert.ok(err(g, { type: 'challenge', pid: 'b', playId: 1 }));
});

test('見逃された反則の記録', () => {
  let g = fixedGame({ a: ['s1-tan60', 's1-sin30'], b: ['s1-sin0', 's1-cos120'], c: ['s1-cos0', 's1-sin45'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-tan60'] });
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-cos120'] }); // 弱い反則
  assert.equal(publicState(g).lastPlay.legal, undefined, '正否は公開しない');
  g = act(g, { type: 'pass', pid: 'c' }); // 締め切り
  assert.equal(g.missedFouls.length, 1);
  const m = g.missedFouls[0];
  assert.equal(m.by, 'b');
  assert.equal(m.reason, 'weak');
  assert.equal(m.lines[0].text, 'cos120° = −1/2');
  assert.ok(err(g, { type: 'challenge', pid: 'a', playId: m.playId }));
});

test('最後の出しにもチャレンジでき、成功すればゲームに戻る', () => {
  let g = fixedGame({ a: ['s1-tan60', 's1-sin30'], b: ['s1-cos120'] });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-tan60'] });
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-cos120'] }); // 反則で上がり
  assert.equal(g.phase, 'lastCall');
  g = act(g, { type: 'challenge', pid: 'a', playId: g.lastPlay.playId });
  assert.equal(g.phase, 'playing');
  assert.equal(g.turn, 'b');
  assert.deepEqual(g.finished, []);
});

test('手札は本人だけ・公開状態には手札の中身がない', () => {
  const g = createGame({ settings: { deckSize: 27, maxPlayers: 3 }, players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }] });
  const pub = publicState(g);
  assert.equal(pub.hands, undefined);
  assert.deepEqual(Object.values(pub.handCounts), [9, 9, 9]);
  assert.equal(handOf(g, 'a').length, 9);
});


// ---------- 通しのシミュレーション ----------
function randomTurnAction(g, rng) {
  const pid = g.turn;
  const hand = g.hands[pid];
  if (g.phase === 'lastCall') return { type: 'pass', pid };
  if (g.field && rng() < 0.25) return { type: 'pass', pid };
  // ときどき反則も出す
  const legalSets = [];
  const byRank = {};
  for (const id of hand) { const c = C(id); const k = c.joker ? 'J' : c.rank; (byRank[k] ||= []).push(id); }
  const jokers = byRank.J || [];
  for (const [k, ids] of Object.entries(byRank)) {
    const pool = k === 'J' ? ids : [...ids, ...jokers];
    for (let n = 1; n <= Math.min(4, pool.length); n++) legalSets.push(pool.slice(0, n));
  }
  if (rng() < 0.15) {
    // 場があるときは場と同じ枚数だけ出せる（枚数違いは出す前に断られる）
    const n = g.field ? g.field.count : Math.min(hand.length, 1 + Math.floor(rng() * 3));
    if (hand.length >= n) return { type: 'play', pid, cardIds: shuffle(hand, rng).slice(0, n) };
  }
  const cands = legalSets.filter(ids => (!g.field || ids.length === g.field.count) && judgePlay(g.field ? { count: g.field.count, rank: g.field.rank, allJoker: g.field.allJoker } : null, cs(...ids), { revolution: g.revolution }).legal);
  if (cands.length) return { type: 'play', pid, cardIds: cands[Math.floor(rng() * cands.length)] };
  if (g.field) return { type: 'pass', pid };
  return { type: 'play', pid, cardIds: [hand[0]] };
}

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('2〜5人でランダムに最後まで回してもエラーにならない（多数回）', () => {
  let games = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const rng = mulberry32(seed);
    const n = 2 + (seed % 4);
    const deckSize = n <= 3 ? 27 : 54;
    const players = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    let g = createGame({ settings: { deckSize, maxPlayers: n, revolution: seed % 5 !== 0 }, players, rng });
    const total = deckSize;
    for (let step = 0; step < 5000 && g.phase !== 'finished'; step++) {
      // ときどき誰かがチャレンジ
      if (g.lastPlay?.status === 'open' && rng() < 0.3) {
        const others = g.seats.map(p => p.id).filter(id => id !== g.lastPlay.by);
        const who = others[Math.floor(rng() * others.length)];
        const r = applyAction(g, { type: 'challenge', pid: who, playId: g.lastPlay.playId });
        assert.equal(r.error, null, r.error);
        g = r.state;
        continue;
      }
      const a = randomTurnAction(g, rng);
      const r = applyAction(g, a);
      assert.equal(r.error, null, `${r.error} seed=${seed} step=${step}`);
      g = r.state;
      // 不変条件: カードの総数は変わらない（手札＋出した札）
      const inHands = Object.values(g.hands).reduce((s, h) => s + h.length, 0);
      assert.ok(inHands <= total);
      if (g.phase !== 'finished') assert.ok(g.turn && !g.finished.includes(g.turn), `手番が不正 seed=${seed}`);
    }
    assert.equal(g.phase, 'finished', `終わらない seed=${seed}`);
    assert.equal(g.finished.length, n);
    assert.equal(new Set(g.finished).size, n);
    games++;
  }
  assert.equal(games, 400);
});

test('設定：27枚は人数に関係なく選べる。既定は人数のおすすめ（4〜5人は54枚）。2〜3人で54枚は選べない', () => {
  for (const n of [2, 3, 4, 5]) assert.equal(normalizeSettings({ maxPlayers: n, deckSize: 27 }).deckSize, 27, `${n}人で27枚`);
  assert.equal(normalizeSettings({ maxPlayers: 4 }).deckSize, 54);
  assert.equal(normalizeSettings({ maxPlayers: 5, deckSize: 54 }).deckSize, 54);
  assert.equal(normalizeSettings({ maxPlayers: 3, deckSize: 54 }).deckSize, 27);
  assert.equal(normalizeSettings({ maxPlayers: 5, deckSize: 99 }).deckSize, 54);
});
