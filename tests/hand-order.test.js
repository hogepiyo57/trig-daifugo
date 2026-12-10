// 手札の並び替え（js/hand-order.js の純粋関数）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reconcileOrder, moveCard, applyOrder, dropIndex, indexAfterMove } from '../js/hand-order.js';

const A = ['a', 'b', 'c', 'd', 'e'];

test('moveCard：前へ・後ろへ・同じ位置・端', () => {
  assert.deepEqual(moveCard(A, 3, 1), ['a', 'd', 'b', 'c', 'e'], '前へ');
  assert.deepEqual(moveCard(A, 1, 3), ['a', 'c', 'd', 'b', 'e'], '後ろへ');
  assert.deepEqual(moveCard(A, 2, 2), A, '同じ位置');
  assert.deepEqual(moveCard(A, 0, 4), ['b', 'c', 'd', 'e', 'a'], '先頭から末尾');
  assert.deepEqual(moveCard(A, 4, 0), ['e', 'a', 'b', 'c', 'd'], '末尾から先頭');
  assert.deepEqual(moveCard(A, -1, 2), A, '範囲外は動かさない');
  assert.deepEqual(moveCard(A, 1, 9), A, '範囲外は動かさない');
  assert.notEqual(moveCard(A, 2, 2), A, 'もとの配列は変えず、新しい配列を返す');
  assert.deepEqual(A, ['a', 'b', 'c', 'd', 'e']);
});

test('reconcileOrder：出したカードは外し、戻ったカードは右端に入れる', () => {
  const order = ['s1-cos60', 's1-sin30', 's1-tan45', 'J1'];
  // 出した（s1-sin30 が消えた）
  assert.deepEqual(reconcileOrder(order, ['s1-cos60', 's1-tan45', 'J1']),['s1-cos60', 's1-tan45', 'J1']);
  // チャレンジ成功で戻った（標準の並びでは先頭でも右端に入る）
  assert.deepEqual(reconcileOrder(['s1-cos60', 's1-tan45', 'J1'], ['s1-sin30', 's1-cos60', 's1-tan45', 'J1']), ['s1-cos60', 's1-tan45', 'J1', 's1-sin30']);
  // 2枚戻ったときは標準の並びの順で右端へ
  assert.deepEqual(reconcileOrder(['s1-tan45'], ['s1-sin30', 's1-cos60', 's1-tan45']), ['s1-tan45', 's1-sin30', 's1-cos60']);
  // 変化なし
  assert.deepEqual(reconcileOrder(order, [...order].reverse()), order);
});

test('reconcileOrder：並びが無ければ標準の並び。重複・不正な入力にも耐える', () => {
  assert.deepEqual(reconcileOrder(undefined, ['x', 'y']), ['x', 'y']);
  assert.deepEqual(reconcileOrder(null, []), []);
  assert.deepEqual(reconcileOrder(['y', 'y', 'q', 'x'], ['x', 'y']), ['y', 'x'], '重複と手札にないものを除く');
});

test('reconcileOrder：2セット目の同じ札は別のID（s1 と s2）として追う', () => {
  const hand = ['s1-sin30', 's2-sin30', 's1-cos60', 's2-cos60'];
  const order = ['s2-sin30', 's1-cos60', 's1-sin30', 's2-cos60'];
  assert.deepEqual(reconcileOrder(order, hand), order);
  // s1-sin30 だけを出す
  assert.deepEqual(reconcileOrder(order, hand.filter(i => i !== 's1-sin30')), ['s2-sin30', 's1-cos60', 's2-cos60']);
});

test('新しいゲーム：並びを捨てて（undefined から）合わせ直すと標準の並びになる', () => {
  const std = ['s1-sin0', 's1-sin30', 's1-cos0', 'J1'];
  const playing = moveCard(std, 3, 0);
  assert.notDeepEqual(playing, std);
  assert.deepEqual(reconcileOrder(undefined, std), std);
});

test('applyOrder：並びの順にカードを返す。並びにないカードは右端', () => {
  const cards = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(applyOrder(cards, ['c', 'a', 'b']).map(c => c.id), ['c', 'a', 'b']);
  assert.deepEqual(applyOrder(cards, ['c']).map(c => c.id), ['c', 'a', 'b']);
  assert.deepEqual(applyOrder(cards, undefined).map(c => c.id), ['a', 'b', 'c']);
  assert.deepEqual(applyOrder(cards, ['z', 'b']).map(c => c.id), ['b', 'a', 'c']);
});

test('整列：手札の標準の並び（handOf の順）のIDをそのまま並びにすれば戻る', () => {
  const std = ['s1-sin0', 's1-cos60', 'J1'];
  const mine = moveCard(std, 2, 0);
  const cards = std.map(id => ({ id }));
  assert.deepEqual(applyOrder(cards, mine).map(c => c.id), ['J1', 's1-sin0', 's1-cos60']);
  assert.deepEqual(applyOrder(cards, std).map(c => c.id), std);
});

test('dropIndex：ポインターの横位置から入れる位置を決める（縦は関係しない）', () => {
  const centers = [10, 30, 50, 70, 90];
  assert.equal(dropIndex(centers, 2, 50), 2, '自分の位置の上は動かない');
  assert.equal(dropIndex(centers, 2, 80), 3, '70 を越えたら 1 つ後ろ');
  assert.equal(dropIndex(centers, 2, 95), 4, '右端');
  assert.equal(dropIndex(centers, 2, 500), 4, '枠の外（右）でも右端');
  assert.equal(dropIndex(centers, 2, 20), 1);
  assert.equal(dropIndex(centers, 2, 0), 0, '左端');
  assert.equal(dropIndex(centers, 2, -300), 0, '枠の外（左）でも左端');
  assert.equal(dropIndex([10], 0, 99), 0, '1枚だけ');
});

test('indexAfterMove：ずれるカードの行き先', () => {
  // 1 → 3：2・3 が 1 つ前へ
  assert.deepEqual([0, 1, 2, 3, 4].map(i => indexAfterMove(i, 1, 3)), [0, 3, 1, 2, 4]);
  // 3 → 1：1・2 が 1 つ後ろへ
  assert.deepEqual([0, 1, 2, 3, 4].map(i => indexAfterMove(i, 3, 1)), [0, 2, 3, 1, 4]);
  assert.deepEqual([0, 1, 2].map(i => indexAfterMove(i, 1, 1)), [0, 1, 2]);
  // moveCard と同じ結果になる
  const moved = moveCard(A, 1, 3);
  A.forEach((id, i) => assert.equal(moved[indexAfterMove(i, 1, 3)], id));
});

test('ui.js・style.css：touch-action と、並びを保存しないこと', () => {
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.hand\s*\{[^}]*touch-action:\s*none/, '手札に touch-action: none');
  const ui = readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8');
  for (const bad of ['localStorage', 'sessionStorage', 'indexedDB']) assert.ok(!ui.includes(bad), `${bad} を使っている`);
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'setPointerCapture']) assert.ok(ui.includes(t), t);
});
