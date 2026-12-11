// 三角比大富豪 — ジョーカー（tan 90°）の1枚出しで場が流れる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, publicState } from '../js/game.js';

function fixedGame(hands, { firstSeat = 0, settings = {} } = {}) {
  const players = Object.keys(hands).map(id => ({ id, name: id }));
  const g = createGame({ settings: { deckSize: 54, maxPlayers: 5, revolution: true, ...settings }, players, firstSeat, rng: () => 0.5 });
  for (const id of Object.keys(hands)) { g.hands[id] = hands[id].slice(); g.revealed[id] = []; }
  return g;
}
const act = (g, a) => { const r = applyAction(g, a); assert.equal(r.error, null, r.error); return r.state; };

test('ジョーカー1枚出し：すぐに場が流れ、出した人がもう一度出す', () => {
  let g = fixedGame({ a: ['s1-sin30', 'J1', 's1-cos0'], b: ['s1-sin60', 's1-cos30'], c: ['s1-tan30', 's1-cos45'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30'] });
  g = act(g, { type: 'play', pid: 'b', cardIds: ['s1-sin60'] });
  assert.ok(g.field, '場に札がある');
  g = act(g, { type: 'play', pid: 'c', cardIds: ['s1-tan30'] });   // 弱い（反則だが出せる）
  g = act(g, { type: 'play', pid: 'a', cardIds: ['J1'] });
  assert.equal(g.field, null, 'ジョーカーで場が流れた');
  assert.equal(g.turn, 'a', '出した人がもう一度出す');
  assert.deepEqual(g.passed, {});
  assert.equal(publicState(g).field, null);
  assert.equal(g.notice.text, 'ジョーカー（tan 90°）で場が流れました');
  assert.equal(g.lastPlay.legal, true);
  // 次は場が空なので、好きな組を出せる（パスはできない）
  assert.ok(applyAction(g, { type: 'pass', pid: 'a' }).error);
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-cos0'] });
  assert.equal(g.field.count, 1);
});

test('ジョーカー1枚を出して手札が空になったら、上がり。次の人が親になる', () => {
  let g = fixedGame({ a: ['J1'], b: ['s1-sin60', 's1-cos30'], c: ['s1-tan30', 's1-cos45'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['J1'] });
  assert.equal(g.field, null);
  assert.ok(g.finished.includes('a'));
  assert.equal(g.turn, 'b', '上がった人の次の人が親');
});

test('ジョーカーを含む複数枚の出しでは、すぐには流れない（全員パスで流れる）', () => {
  let g = fixedGame({ a: ['s1-sin30', 'J1', 's1-cos0'], b: ['s1-sin60', 's1-cos30'], c: ['s1-tan30', 's1-cos45'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['s1-sin30'] });
  g = act(g, { type: 'pass', pid: 'b' });
  g = act(g, { type: 'pass', pid: 'c' });
  assert.equal(g.field, null, '全員パスで流れる（従来どおり）');
  // ジョーカー2枚（どちらもジョーカー）の組は、1枚出しではないので、すぐには流れない
  let h = fixedGame({ a: ['J1', 'J2', 's1-cos0'], b: ['s1-sin60', 's1-cos30'], c: ['s1-tan30', 's1-cos45'] }, { firstSeat: 0 });
  h = act(h, { type: 'play', pid: 'a', cardIds: ['J1', 'J2'] });
  assert.ok(h.field, 'ジョーカー2枚はすぐには流れない');
  assert.equal(h.turn, 'b');
});

test('ジョーカー1枚出しにチャレンジしても失敗（反則ではない）。ゲームは続く', () => {
  let g = fixedGame({ a: ['J1', 's1-cos0'], b: ['s1-sin60', 's1-cos30'], c: ['s1-tan30', 's1-cos45'] }, { firstSeat: 0 });
  g = act(g, { type: 'play', pid: 'a', cardIds: ['J1'] });
  const playId = g.lastPlay.playId;
  g = act(g, { type: 'challenge', pid: 'b', playId });
  assert.equal(g.field, null, '場は流れたまま');
  assert.equal(g.turn, 'a');
  assert.equal(g.phase, 'playing');
});
