// 三角比大富豪 — database.rules.json の形のチェック
// ルールが実際に効くかは Firebase コンソールのルールシミュレータで確かめる（README の確認項目）。
// ここでは、JSON として正しいことと、要件がルールに現れていることを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../database.rules.json', import.meta.url), 'utf8');
const room = () => JSON.parse(text).rules.rooms.$code;
const has = (s, part) => assert.ok(typeof s === 'string' && s.includes(part), `「${part}」がありません: ${s}`);

test('JSON として読める・全体は既定で拒否', () => {
  const j = JSON.parse(text);
  assert.equal(j.rules['.read'], false);
  assert.equal(j.rules['.write'], false);
  assert.ok(j.rules.rooms.$code);
  assert.equal(j.rules.rooms['.read'], undefined, 'ルーム一覧は読めない');
});

test('① 認証済みだけ：すべての .read / .write に auth != null', () => {
  const walk = (node, path) => {
    for (const [k, v] of Object.entries(node)) {
      if ((k === '.read' || k === '.write') && typeof v === 'string') has(v, 'auth != null');
      else if (v && typeof v === 'object') walk(v, `${path}/${k}`);
    }
  };
  walk(room(), 'rooms/$code');
});

test('② 作成は存在しないコードだけ・meta はホストだけ・コードは4桁', () => {
  const r = room();
  has(r['.validate'], '$code.matches(/^[1-9][0-9][0-9][0-9]$/)');
  has(r.meta['.write'], '!data.parent().exists()');
  has(r.meta['.write'], "newData.child('hostUid').val() === auth.uid");
  has(r['.write'], "data.child('meta/hostUid').val() === auth.uid");
  has(r.meta['.validate'], "newData.child('hostUid').val() === data.child('hostUid').val()");
  has(r.meta.status['.validate'], 'waiting|playing|finished');
  has(r.meta.settings.deckSize['.validate'], '27');
  has(r.meta.settings.deckSize['.validate'], '54');
  assert.equal(r.$other['.validate'], false, '決めた子のほかは置けない');
});

test('③ 手札：読むのは本人だけ、書くのはホストだけ', () => {
  const h = room().hands;
  assert.equal(h['.read'], undefined, 'hands 全体は誰も読めない');
  assert.equal(h['.write'], undefined);
  has(h.$uid['.read'], 'auth.uid === $uid');
  assert.equal(h.$uid['.write'], undefined, '本人も書けない（ホストはルーム全体の .write で書く）');
  assert.equal(room()['.read'], undefined, 'ルーム全体を読む権限はだれにもない（他人の手札が読めないように）');
});

test('④ pub・hostState はホストだけが書く／hostState はホストだけが読む', () => {
  const r = room();
  assert.equal(r.pub['.write'], undefined);
  assert.equal(r.hostState['.write'], undefined);
  has(r.pub['.read'], 'members');
  has(r.hostState['.read'], "meta/hostUid').val() === auth.uid");
});

test('⑤ members は本人が自分の分だけ。定員は seats（s0〜s4 と人数上限）で決まる', () => {
  const r = room();
  has(r.members.$uid['.write'], 'auth.uid === $uid');
  has(r.members.$uid['.validate'], "child('seats')");
  has(r.members.$uid.name['.validate'], 'length <= 10');
  has(r.members.$uid.seat['.validate'], '/^s[0-4]$/');
  has(r.seats.$seat['.write'], "meta/status').val() === 'waiting'");
  has(r.seats.$seat['.write'], '!data.exists() && newData.val() === auth.uid');
  has(r.seats.$seat['.validate'], "maxPlayers').val() >= 5");
});

test('⑥ actions は本人が書き、ホストが読む／消す。results は本人が読んで消す', () => {
  const r = room();
  has(r.actions['.read'], "meta/hostUid').val() === auth.uid");
  has(r.actions.$uid.$key['.write'], 'auth.uid === $uid');
  has(r.actions.$uid.$key.type['.validate'], 'play|pass|challenge');
  has(r.actions.$uid.$key.at['.validate'], 'now');
  has(r.actions.$uid.$key.cardIds.$i['.validate'], '[0-3]');
  has(r.results.$uid['.read'], 'auth.uid === $uid');
  has(r.results.$uid.$key['.write'], '!newData.exists()');
});

test('⑧ 時刻の偽装を防ぐ：actions の at と meta の createdAt は === now（joinedAt は <= now のまま）', () => {
  const r = room();
  assert.equal(r.actions.$uid.$key.at['.validate'], 'newData.isNumber() && newData.val() === now');
  assert.equal(r.meta.createdAt['.validate'], 'newData.isNumber() && newData.val() === now');
  has(r.members.$uid.joinedAt['.validate'], 'newData.val() <= now');
});

test('⑨ ルームの枠 roomSlots/{0〜9}：空きか期限切れ（4時間）だけ確保でき、消せるのは本人だけ', () => {
  const s = JSON.parse(text).rules.roomSlots;
  assert.ok(s, 'roomSlots がある');
  assert.equal(s['.read'], undefined, '枠の一覧はだれも読めない');
  assert.equal(s['.write'], undefined, '枠をまとめて書けない');
  const n = s.$n;
  has(n['.write'], 'auth != null');
  has(n['.write'], '$n.matches(/^[0-9]$/)');
  has(n['.validate'], '$n.matches(/^[0-9]$/)');
  has(n['.write'], '!data.exists()');
  has(n['.write'], "data.child('at').val() < now - 14400000");
  has(n['.write'], "!newData.exists() && data.child('hostUid').val() === auth.uid");
  has(n['.validate'], "hasChildren(['code', 'hostUid', 'at'])");
  has(n.hostUid['.validate'], 'newData.val() === auth.uid');
  has(n.at['.validate'], 'newData.val() === now');
  has(n.code['.validate'], '/^[1-9][0-9][0-9][0-9]$/');
  assert.equal(n.$other['.validate'], false);
  // 読めるのは期限切れの枠だけ（前のルームを消すため）
  has(n['.read'], 'auth != null');
  has(n['.read'], "data.child('at').val() < now - 14400000");
  assert.equal(14400000, 4 * 60 * 60 * 1000);
});

test('⑩ meta の作成は「自分の枠がこのコードを指している」ときだけ。slot は 0〜9・変更不可', () => {
  const r = room();
  has(r.meta['.write'], "root.child('roomSlots').child(newData.child('slot').val()).child('code').val() === $code");
  has(r.meta['.write'], "root.child('roomSlots').child(newData.child('slot').val()).child('hostUid').val() === auth.uid");
  has(r.meta['.write'], "newData.child('slot').isString()");
  has(r.meta['.validate'], "'slot'");
  has(r.meta['.validate'], "newData.child('slot').val() === data.child('slot').val()");
  has(r.meta.slot['.validate'], '/^[0-9]$/');
});

test('⑪ 古いルームはだれでも削除できる（削除だけ・枠がもう別のルームを指しているとき）', () => {
  const w = room()['.write'];
  has(w, "data.child('meta/hostUid').val() === auth.uid");
  has(w, "!newData.exists() && data.child('meta/slot').isString() && root.child('roomSlots').child(data.child('meta/slot').val()).child('code').val() !== $code");
  // 削除の条件は OR の右側にあり、作成・更新（newData がある）では通らない
  assert.match(w, /\|\| \(!newData\.exists\(\) && /);
});

test('⑦ 型と長さの検証がある', () => {
  const r = room();
  has(r.meta.settings.maxPlayers['.validate'], 'newData.isNumber()');
  has(r.meta.settings.hint['.validate'], 'none|figure|value');
  has(r.meta.settings.zeroCut['.validate'], 'isBoolean');
  has(r.members.$uid.connected['.validate'], 'isBoolean');
  has(r.pub['.validate'], 'isString');
  has(r.hands.$uid['.validate'], 'length <= ');
  has(r.results.$uid.$key.error['.validate'], 'length <= 200');
});
