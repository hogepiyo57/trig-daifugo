// 三角比大富豪 — 参加リンク（js/join-link.js）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRoomCode, buildJoinLink, readRoomParam } from '../js/join-link.js';

test('isRoomCode：1〜9で始まる4桁の数字だけ', () => {
  for (const ok of ['1000', '4827', '9999']) assert.ok(isRoomCode(ok), ok);
  for (const ng of ['', '123', '12345', '0427', '0000', 'abcd', '12a4', ' 4827', '4827 ', '４８２７', '<script>', '48\n27', null, undefined, 4827]) {
    assert.ok(!isRoomCode(ng), String(ng));
  }
});

test('buildJoinLink：正しいコードで ?room= つきのリンクができる', () => {
  assert.equal(buildJoinLink('http://localhost:8765/', '4827'), 'http://localhost:8765/?room=4827');
  assert.equal(buildJoinLink('https://example.com/', '1000'), 'https://example.com/?room=1000');
});

test('buildJoinLink：GitHub Pages のようなサブパスでも正しい（origin + pathname）', () => {
  assert.equal(buildJoinLink('https://hogepiyo57.github.io/trig-daifugo/', '4827'), 'https://hogepiyo57.github.io/trig-daifugo/?room=4827');
  assert.equal(buildJoinLink('https://hogepiyo57.github.io/trig-daifugo/index.html', '9999'), 'https://hogepiyo57.github.io/trig-daifugo/index.html?room=9999');
  assert.equal(buildJoinLink('https://example.com/a/b%20c/', '2222'), 'https://example.com/a/b%20c/?room=2222');
});

test('buildJoinLink：既存のクエリ・ハッシュは引き継がない', () => {
  assert.equal(buildJoinLink('http://localhost:8765/?demo=wait&local#x', '4827'), 'http://localhost:8765/?room=4827');
  assert.equal(buildJoinLink('http://localhost:8765/?room=1111', '4827'), 'http://localhost:8765/?room=4827');
});

test('buildJoinLink：コードが不正なら作らない（null）', () => {
  const base = 'https://example.com/app/';
  for (const bad of ['123', '0427', '12345', 'abcd', '', ' ', '<script>', '"><img src=x>', '4827&room=1', '4827#', null, undefined, 4827]) {
    assert.equal(buildJoinLink(base, bad), null, String(bad));
  }
});

test('buildJoinLink：アドレスが http(s) でなければ作らない（file:// など）', () => {
  for (const bad of ['null', '', 'file:///C:/app/index.html', 'javascript:alert(1)', 'data:text/html,x', 'not a url', undefined]) {
    assert.equal(buildJoinLink(bad, '4827'), null, String(bad));
  }
});

test('readRoomParam：正しい形のコードを読む', () => {
  assert.equal(readRoomParam('?room=4827'), '4827');
  assert.equal(readRoomParam('room=4827'), '4827');
  assert.equal(readRoomParam('?room=1000'), '1000');
});

test('readRoomParam：ほかのクエリと混ざっていても読める', () => {
  assert.equal(readRoomParam('?demo=wait&room=4827&local'), '4827');
  assert.equal(readRoomParam('?local&room=9999'), '9999');
});

test('readRoomParam：不正な形・無いときは null', () => {
  for (const bad of ['', '?', '?demo=wait', '?room=', '?room=123', '?room=0427', '?room=12345', '?room=abcd', '?room=48a7',
    '?room=%3Cscript%3E', '?room=4827%20', '?room=%204827', '?room=4827x', '?rooms=4827', '?Room=4827', null, undefined]) {
    assert.equal(readRoomParam(bad), null, String(bad));
  }
});

test('readRoomParam：複数回の指定は、どれか決められないので null', () => {
  assert.equal(readRoomParam('?room=4827&room=4827'), null);
  assert.equal(readRoomParam('?room=4827&room=1234'), null);
  assert.equal(readRoomParam('?room=abcd&room=4827'), null);
});

test('buildJoinLink と readRoomParam はつながる（リンク → 読み取り）', () => {
  const link = buildJoinLink('https://hogepiyo57.github.io/trig-daifugo/', '4827');
  assert.equal(readRoomParam(new URL(link).search), '4827');
});
