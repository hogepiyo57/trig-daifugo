// 三角比大富豪 — net.js（Firebase版アダプタ）のテスト
// 実際の Firebase にはつながず、tests/fake-firebase.js のメモリ上の偽実装で動かす。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNet, orderActions, toGameAction, memberList, ROOM_STORAGE_KEY, SLOT_COUNT, ROOMS_FULL_MESSAGE, ROOM_CLOSED_MESSAGE, ROOM_DELETED_MESSAGE, HOST_ABSENT_MS } from '../js/net.js';
import { cardValue } from '../js/cards.js';
import { createFakeServer, memoryStorage, SLOT_TTL_MS } from './fake-firebase.js';

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
/** 決まった値を順に返す乱数（ルームコードを決める用） */
const seq = (...xs) => { let i = 0; return () => xs[Math.min(i++, xs.length - 1)]; };
/** ルームコード n になる乱数の値 */
const forCode = n => (n - 1000 + 0.5) / 9000;

function makeWorld(t) {
  const server = createFakeServer();
  const nets = [];
  function player(uid, opt = {}) {
    const client = opt.client ?? server.connect(uid);
    const storage = opt.storage ?? memoryStorage();
    const net = createNet({
      backend: client.backend, storage, random: opt.random ?? lcg(uid.length * 7919 + nets.length),
      rng: opt.rng ?? lcg(42), actionTimeoutMs: opt.timeout ?? 3000,
      now: opt.now ?? (() => server.clock),
    });
    nets.push(net);
    const p = { uid, client, storage, net, v: null };
    net.subscribe(v => { p.v = v; });
    return p;
  }
  t.after(() => nets.forEach(n => n.dispose()));
  return { server, player };
}

async function roomWith(world, names, settings = { maxPlayers: 4 }) {
  const { server, player } = world;
  const [hostName, ...rest] = names;
  const host = player(hostName, { random: seq(forCode(4321)) });
  const r = await host.net.createRoom(settings, hostName.toUpperCase());
  assert.equal(r.ok, true, r.error);
  await server.settle();
  const others = [];
  for (const n of rest) {
    const p = player(n);
    const j = await p.net.joinRoom(r.code, n.toUpperCase());
    assert.equal(j.ok, true, j.error);
    others.push(p);
  }
  await server.settle();
  return { code: r.code, host, others, all: [host, ...others] };
}

const byId = (ps, id) => ps.find(p => p.uid === id);

// ---------- 小さな関数 ----------
test('orderActions: サーバ時刻の早い順、同時刻はキー順', () => {
  const list = orderActions({
    u1: { kb: { type: 'pass', at: 30 }, ka: { type: 'pass', at: 10 } },
    u2: { kz: { type: 'challenge', playId: 1, at: 20 }, ky: { type: 'pass', at: 20 } },
    u3: { kx: { type: 'pass' } },
  });
  assert.deepEqual(list.map(a => `${a.uid}/${a.key}`), ['u1/ka', 'u2/ky', 'u2/kz', 'u1/kb', 'u3/kx']);
});

test('toGameAction: 中身を検証して game.js の形にする', () => {
  assert.deepEqual(toGameAction({ uid: 'a', type: 'play', cardIds: ['J1'] }).action, { type: 'play', pid: 'a', cardIds: ['J1'] });
  assert.deepEqual(toGameAction({ uid: 'a', type: 'play' }).action.cardIds, []);
  assert.equal(toGameAction({ uid: 'a', type: 'play', cardIds: [1] }).error, '不明なカードです');
  assert.equal(toGameAction({ uid: 'a', type: 'hack' }).error, '不明な操作です');
  assert.equal(toGameAction({ uid: 'a', type: 'challenge', playId: '1' }).error, 'チャレンジの対象がわかりません');
  assert.deepEqual(memberList({ b: { name: 'B', seat: 's2' }, a: { name: 'A', seat: 's0', connected: false } }),
    [{ id: 'a', name: 'A', seat: 0, connected: false }, { id: 'b', name: 'B', seat: 2, connected: true }]);
});

// ---------- ルーム ----------
test('ルーム作成：4桁コード・meta・席・保存', async t => {
  const w = makeWorld(t);
  const host = w.player('hostA', { random: seq(forCode(1000)) });
  const r = await host.net.createRoom({ maxPlayers: 5, deckSize: 27 }, 'たろう');
  assert.equal(r.ok, true);
  assert.equal(r.code, '1000');
  await w.server.settle();
  const meta = w.server.read('rooms/1000/meta');
  assert.equal(meta.hostUid, 'hostA');
  assert.equal(meta.status, 'waiting');
  assert.equal(meta.settings.deckSize, 27, '5人でも27枚を選べる');
  assert.equal(typeof meta.createdAt, 'number');
  assert.equal(w.server.read('rooms/1000/seats/s0'), 'hostA');
  assert.equal(w.server.read('rooms/1000/members/hostA/name'), 'たろう');
  assert.equal(host.storage.getItem(ROOM_STORAGE_KEY), '1000');
  assert.equal(host.v.room.code, '1000');
  assert.equal(host.v.room.hostId, 'hostA');
  assert.equal(host.v.me, 'hostA');
  assert.equal(host.v.pub, null);
  // 9999 も範囲内
  const h2 = w.player('hostB', { random: seq(forCode(9999)) });
  assert.equal((await h2.net.createRoom({}, 'B')).code, '9999');
});

test('ルーム作成：既存コードと重なったら別のコードにする', async t => {
  const w = makeWorld(t);
  w.server.put('rooms/1234/meta', { hostUid: 'other', settings: { maxPlayers: 2 }, status: 'waiting', createdAt: 1 });
  w.server.put('rooms/2345/members/x', { name: 'meta なしの残骸' });
  const host = w.player('h', { random: seq(forCode(1234), forCode(1234), forCode(5678)) });
  const r = await host.net.createRoom({}, 'H');
  assert.equal(r.code, '5678');
  assert.equal(w.server.read('rooms/1234/meta/hostUid'), 'other', '既存のルームは書きかえない');
});

test('参加：存在確認・コードの形・ニックネーム', async t => {
  const w = makeWorld(t);
  const { code } = await roomWith(w, ['h']);
  const p = w.player('b');
  assert.equal((await p.net.joinRoom('1111', 'B')).error, 'そのルームは見つかりません');
  assert.equal((await p.net.joinRoom('0123', 'B')).error, 'そのルームは見つかりません');
  assert.equal((await p.net.joinRoom('12a4', 'B')).error, 'そのルームは見つかりません');
  assert.equal((await p.net.joinRoom(code, '')).error, 'ニックネームを入れてください');
  assert.equal((await p.net.joinRoom(code, 'あいうえおかきくけこさ')).error, 'ニックネームは10文字までです');
  assert.equal((await p.net.joinRoom(code, 'H')).error, '同じニックネームの人がいます');
  assert.equal(p.v.room, null);
  const ok = await p.net.joinRoom(code, 'あいうえおかきくけこ');
  assert.equal(ok.ok, true);
  await w.server.settle();
  assert.deepEqual(p.v.room.members.map(m => [m.id, m.seat]), [['h', 0], ['b', 1]]);
});

test('定員：満員なら入れない（同時に入っても1人だけ）', async t => {
  const w = makeWorld(t);
  const { code } = await roomWith(w, ['h'], { maxPlayers: 2 });
  const b = w.player('b'), c = w.player('c');
  const [rb, rc] = await Promise.all([b.net.joinRoom(code, 'B'), c.net.joinRoom(code, 'C')]);
  const oks = [rb, rc].filter(r => r.ok);
  assert.equal(oks.length, 1, '1人だけ入れる');
  assert.equal([rb, rc].find(r => !r.ok).error, '満員です');
  await w.server.settle();
  assert.equal(Object.keys(w.server.read(`rooms/${code}/members`)).length, 2);
  assert.equal(w.server.read(`rooms/${code}/seats/s2`), null);
  const d = w.player('d');
  assert.equal((await d.net.joinRoom(code, 'D')).error, '満員です');
});

test('退室：待機中は席を空ける。ホストが出るとルームが閉じる', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b, c] } = await roomWith(w, ['h', 'b', 'c']);
  assert.equal((await b.net.leave()).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/members/b`), null);
  assert.equal(w.server.read(`rooms/${code}/seats/s1`), null);
  assert.equal(b.v.room, null);
  assert.equal(b.storage.getItem(ROOM_STORAGE_KEY), null);
  assert.deepEqual(host.v.room.members.map(m => m.id), ['h', 'c']);
  // 空いた席に新しい人が入れる
  const d = w.player('d');
  assert.equal((await d.net.joinRoom(code, 'D')).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/seats/s1`), 'd');
  // ホストが出る → ルームも枠も消え、ほかの人はトップへ
  const slot = w.server.read(`rooms/${code}/meta/slot`);
  assert.equal(w.server.read(`roomSlots/${slot}/code`), code);
  await host.net.leave();
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}`), null);
  assert.equal(w.server.read(`roomSlots/${slot}`), null, '枠も空く');
  assert.equal(c.v.room, null);
  assert.equal(c.v.conn.message, ROOM_CLOSED_MESSAGE);
  assert.equal(c.storage.getItem(ROOM_STORAGE_KEY), null);
});

// ---------- ルームの枠（同時に10個まで）と削除 ----------
test('枠：作成で roomSlots に { code, hostUid, at } が入り、meta に slot が入る', async t => {
  const w = makeWorld(t);
  const { code, host } = await roomWith(w, ['h']);
  const slot = w.server.read(`rooms/${code}/meta/slot`);
  assert.match(slot, /^[0-9]$/);
  const s = w.server.read(`roomSlots/${slot}`);
  assert.equal(s.code, code);
  assert.equal(s.hostUid, 'h');
  assert.equal(typeof s.at, 'number');
  assert.equal(Object.keys(w.server.read('roomSlots')).length, 1);
  assert.equal(host.v.room.code, code);
});

test('枠：ルームは10個まで。11個目は「いっぱい」', async t => {
  const w = makeWorld(t);
  const hosts = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const h = w.player(`host${i}`, { random: lcg(100 + i) });
    const r = await h.net.createRoom({}, `H${i}`);
    assert.equal(r.ok, true, r.error);
    hosts.push({ h, code: r.code });
  }
  await w.server.settle();
  const slots = w.server.read('roomSlots');
  assert.equal(Object.keys(slots).length, SLOT_COUNT);
  assert.equal(new Set(Object.values(slots).map(s => s.code)).size, SLOT_COUNT, 'コードは重ならない');
  const x = w.player('x');
  assert.deepEqual(await x.net.createRoom({}, 'X'), { ok: false, error: ROOMS_FULL_MESSAGE });
  assert.equal(ROOMS_FULL_MESSAGE, 'いま使えるルームがいっぱいです。しばらくしてからもう一度試してください');
  assert.equal(x.v.room, null);
  // 確保済みの枠には、ほかの人は書けない（ルールのまね）
  await assert.rejects(x.client.backend.set('roomSlots/0', { code: '1111', hostUid: 'x', at: { '.sv': 'timestamp' } }));
  // 1つ閉じれば作れる
  await hosts[3].h.net.leave();
  await w.server.settle();
  const r = await x.net.createRoom({}, 'X');
  assert.equal(r.ok, true, r.error);
});

test('枠：期限切れ（4時間）の枠は再利用でき、古いルームは消える', async t => {
  const w = makeWorld(t);
  const hosts = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const h = w.player(`host${i}`, { random: lcg(200 + i) });
    const r = await h.net.createRoom({}, `H${i}`);
    assert.equal(r.ok, true, r.error);
    hosts.push({ h, code: r.code });
  }
  await w.server.settle();
  // 1つだけ古くする（ホストが端末を閉じて削除しそこなった想定）
  const stale = hosts[5];
  const staleSlot = w.server.read(`rooms/${stale.code}/meta/slot`);
  w.server.put(`roomSlots/${staleSlot}/at`, w.server.clock - SLOT_TTL_MS - 1);
  // 期限前の枠は読めない・期限切れの枠だけ読める
  const used = new Set(hosts.map(o => Number(o.code)));
  const free = [8888, 7777, 6666, 5555].find(n => !used.has(n));
  const x = w.player('x', { random: seq(forCode(free)) });
  await x.net.ready;
  await assert.rejects(x.client.backend.get(`roomSlots/${staleSlot === '0' ? '1' : '0'}`));
  assert.equal((await x.client.backend.get(`roomSlots/${staleSlot}`)).code, stale.code);
  const r = await x.net.createRoom({}, 'X');
  assert.equal(r.ok, true, r.error);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${r.code}/meta/slot`), staleSlot, '期限切れの枠を引きつぐ');
  assert.equal(w.server.read(`roomSlots/${staleSlot}/hostUid`), 'x');
  assert.equal(w.server.read(`rooms/${stale.code}`), null, '古いルームは消える');
  assert.equal(stale.h.v.room, null, '古いルームのホストもトップに戻る');
  // ほかのルームはそのまま
  for (const { code } of hosts.filter(o => o !== stale)) assert.ok(w.server.read(`rooms/${code}/meta`));
  // 古いホストが今さら退室しても、新しい人の枠は消えない
  await stale.h.net.leave();
  assert.equal(w.server.read(`roomSlots/${staleSlot}/hostUid`), 'x');
});

test('削除：ほかの人は、枠がまだ指しているルームを消せない／指していなければ消せる（削除だけ）', async t => {
  const w = makeWorld(t);
  const { code, others: [b] } = await roomWith(w, ['h', 'b']);
  await assert.rejects(b.client.backend.remove(`rooms/${code}`), '枠が指している間は消せない');
  assert.ok(w.server.read(`rooms/${code}/meta`));
  // 枠が別のルームを指すようになったら、だれでも消せる（ただし削除だけ）
  const slot = w.server.read(`rooms/${code}/meta/slot`);
  w.server.put(`roomSlots/${slot}/code`, '9999');
  await assert.rejects(b.client.backend.set(`rooms/${code}`, { meta: { hostUid: 'b' } }), '上書きはできない');
  await b.client.backend.remove(`rooms/${code}`);
  assert.equal(w.server.read(`rooms/${code}`), null);
});

test('退室：ホスト以外の退室ではルームも枠も消えない（待機中・結果画面）', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b, c], all } = await roomWith(w, ['h', 'b', 'c'], { maxPlayers: 3 });
  const slot = w.server.read(`rooms/${code}/meta/slot`);
  await c.net.leave();
  await w.server.settle();
  assert.ok(w.server.read(`rooms/${code}/meta`));
  assert.equal(w.server.read(`roomSlots/${slot}/code`), code);
  // 2人で最後まで遊んで、結果画面で b が退室
  await host.net.startGame();
  await w.server.settle();
  const players = all.filter(p => p !== c);
  for (let i = 0; i < 200 && host.v.pub.phase !== 'finished'; i++) {
    const tp = byId(players, host.v.pub.turn);
    const r = host.v.pub.phase === 'lastCall' ? await tp.net.pass() : await tp.net.play([tp.v.hand[0].id]);
    assert.equal(r.ok, true, r.error);
    await w.server.settle();
  }
  assert.equal(host.v.pub.phase, 'finished');
  assert.equal((await b.net.leave()).ok, true);
  await w.server.settle();
  assert.ok(w.server.read(`rooms/${code}/meta`), 'ルームは残る');
  assert.equal(w.server.read(`roomSlots/${slot}/code`), code, '枠も残る');
  assert.equal(w.server.read(`rooms/${code}/members/b`), null, 'b だけ抜ける');
  assert.equal(b.v.room, null);
  assert.equal(host.v.room.status, 'finished');
  // 結果画面でホストが退室 → ルームと枠が消える
  assert.equal((await host.net.leave()).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}`), null);
  assert.equal(w.server.read(`roomSlots/${slot}`), null);
});

test('時刻：操作の at・meta の createdAt はサーバ時刻（serverTimestamp）で書く', async t => {
  const w = makeWorld(t);
  const { code, host, all } = await roomWith(w, ['h', 'b']);
  const meta = w.server.read(`rooms/${code}/meta`);
  // 偽の Firebase では、書き込んだ瞬間の clock に置きかわる。数値で、いまの clock 以下
  assert.equal(typeof meta.createdAt, 'number');
  assert.ok(meta.createdAt < w.server.clock);
  await host.net.startGame();
  await w.server.settle();
  const sent = [];
  for (const p of all) {
    const orig = p.client.backend.set;
    p.client.backend.set = (path, v) => { if (/\/actions\//.test(path)) sent.push(v); return orig(path, v); };
  }
  const tp = byId(all, host.v.pub.turn);
  await tp.net.play([tp.v.hand[0].id]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].at, { '.sv': 'timestamp' }, '端末の時計ではなくサーバ時刻のしるしで書く');
});

// ---------- ゲーム ----------
test('開始と進行：操作は actions 経由でホストが処理し、結果が返る', async t => {
  const w = makeWorld(t);
  const { code, host, others, all } = await roomWith(w, ['h', 'b', 'c']);
  const [b] = others;
  assert.equal((await b.net.startGame()).error, '開始できるのはホストだけです');
  assert.equal((await host.net.startGame()).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/meta/status`), 'playing');
  assert.equal(w.server.read(`rooms/${code}/meta/gameNo`), 1);
  let total = 0;
  for (const p of all) {
    assert.ok(p.v.pub, `${p.uid} に pub が届く`);
    assert.equal(p.v.pub.phase, 'playing');
    const ids = JSON.parse(w.server.read(`rooms/${code}/hands/${p.uid}`));
    assert.deepEqual(p.v.hand.map(c => c.id).sort(), ids.slice().sort(), '自分の手札が届く');
    total += ids.length;
  }
  assert.equal(total, 54);
  // 参加後の入室は拒否
  const d = w.player('d');
  assert.equal((await d.net.joinRoom(code, 'D')).error, 'ゲームが始まっています');

  // 手番でない人が出す → エラーが本人に返る
  const turn = host.v.pub.turn;
  const notTurn = all.find(p => p.uid !== turn);
  const e = await notTurn.net.play([notTurn.v.hand[0].id]);
  assert.deepEqual(e, { ok: false, error: 'あなたの番ではありません' });
  // 手番の人が出す
  const tp = byId(all, turn);
  const card = tp.v.hand[0].id;
  const before = tp.v.hand.length;
  assert.deepEqual(await tp.net.play([card]), { ok: true });
  await w.server.settle();
  for (const p of all) {
    assert.deepEqual(p.v.pub.field.cardIds, [card]);
    assert.equal(p.v.pub.handCounts[turn], before - 1);
  }
  assert.equal(tp.v.hand.length, before - 1);
  assert.equal(w.server.read(`rooms/${code}/actions`), null, '処理済みの操作は消える');
  assert.equal(w.server.read(`rooms/${code}/results`), null, '返事は本人が読んで消す');
  // hostState はホストの全状態
  assert.equal(JSON.parse(w.server.read(`rooms/${code}/hostState`)).playCounter, 1);
  // pub には他人の手札の中身も、出しの正否も載らない
  const pubRaw = JSON.parse(w.server.read(`rooms/${code}/pub`));
  assert.equal(pubRaw.hands, undefined);
  assert.equal(pubRaw.lastPlay.legal, undefined);

  // 他人の手札を一度も読まない／ホスト以外は hostState と actions を読まない
  for (const p of [...all, d]) {
    for (const { path } of p.client.readLog) {
      const m = path.match(/\/hands\/([^/]+)/);
      if (m) assert.equal(m[1], p.uid, `${p.uid} が ${path} を読んだ`);
      if (/\/hands$/.test(path)) assert.fail(`${p.uid} が手札全体 ${path} を読んだ`);
      if (p !== host) assert.ok(!/hostState|\/actions/.test(path), `${p.uid} が ${path} を読んだ`);
    }
  }
});

test('同時チャレンジ：サーバ時刻の早い1人だけが有効', async t => {
  const w = makeWorld(t);
  const { code, host, all } = await roomWith(w, ['h', 'b', 'c']);
  await host.net.startGame();
  await w.server.settle();
  const turn = host.v.pub.turn;
  const tp = byId(all, turn);
  assert.equal((await tp.net.play([tp.v.hand[0].id])).ok, true);
  await w.server.settle();
  const playId = host.v.pub.lastPlay.playId;
  const [early, late] = all.filter(p => p.uid !== turn);
  // 届く順やキーの順ではなく、サーバ時刻 at の順で処理されることを確かめる
  early.client.backend.pushKey = () => 'zzzz-early';
  late.client.backend.pushKey = () => 'aaaa-late';
  host.client.pause();
  w.server.clock = 5000;
  const pLate = late.net.challenge(playId);
  await w.server.settle();
  w.server.clock = 4000;
  const pEarly = early.net.challenge(playId);
  await w.server.settle();
  const acts = w.server.read(`rooms/${code}/actions`);
  assert.equal(acts[late.uid]['aaaa-late'].at, 5000);
  assert.equal(acts[early.uid]['zzzz-early'].at, 4000);
  host.client.resume();
  const [rEarly, rLate] = await Promise.all([pEarly, pLate]);
  assert.deepEqual(rEarly, { ok: true });
  assert.deepEqual(rLate, { ok: false, error: 'この出しは判定済みです' });
  await w.server.settle();
  for (const p of all) assert.equal(p.v.pub.event.challenger, early.uid);
});

test('切断と再接続：connected が切りかわり、ホスト離脱中は操作を止める', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b, c] } = await roomWith(w, ['h', 'b', 'c']);
  await host.net.startGame();
  await w.server.settle();
  b.client.goOffline();
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/members/b/connected`), false);
  assert.equal(host.v.room.members.find(m => m.id === 'b').connected, false);
  b.client.goOnline();
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/members/b/connected`), true);
  assert.equal(c.v.room.members.find(m => m.id === 'b').connected, true);
  // ホストが切れたら、ほかの人の操作は送らずに止める
  host.client.goOffline();
  await w.server.settle();
  assert.equal(c.v.room.members.find(m => m.id === 'h').connected, false);
  assert.deepEqual(await c.net.pass(), { ok: false, error: 'ホストが再接続中です。少し待ってください' });
  host.client.goOnline();
  await w.server.settle();
  assert.equal(c.v.room.members.find(m => m.id === 'h').connected, true);
});

test('リロード：保存したコードと同じ uid で同じ席に戻る', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b] } = await roomWith(w, ['h', 'b', 'c']);
  await host.net.startGame();
  await w.server.settle();
  const hand = b.v.hand.map(c => c.id);
  b.net.dispose();
  b.client.goOffline();
  await w.server.settle();
  const b2 = w.player('b', { storage: b.storage });
  await b2.net.ready;
  await w.server.settle();
  assert.equal(b2.v.room.code, code);
  assert.equal(b2.v.room.members.find(m => m.id === 'b').seat, 1);
  assert.equal(b2.v.room.members.find(m => m.id === 'b').connected, true);
  assert.deepEqual(b2.v.hand.map(c => c.id), hand);
  assert.equal(b2.v.pub.phase, 'playing');
  // 保存が消えていても、同じコードで入り直せば同じ席に戻る
  const b3 = w.player('b');
  const r = await b3.net.joinRoom(code, 'なんでも');
  assert.deepEqual(r, { ok: true, myId: 'b', rejoined: true });
  await w.server.settle();
  assert.deepEqual(b3.v.hand.map(c => c.id), hand);
  // 保存したルームがもう無ければ、トップに戻る
  const st = memoryStorage({ [ROOM_STORAGE_KEY]: '7777' });
  const x = w.player('x', { storage: st });
  await x.net.ready;
  assert.equal(x.v.room, null);
  assert.equal(st.getItem(ROOM_STORAGE_KEY), null);
});

test('ホストのリロード：hostState から再開し、届いていた操作を処理する', async t => {
  const w = makeWorld(t);
  const { code, host, all } = await roomWith(w, ['h', 'b', 'c']);
  await host.net.startGame();
  await w.server.settle();
  // ホストの画面が落ちる（まだ切断は検知されていない）
  host.net.dispose();
  const turn = host.v.pub.turn;
  // ホスト以外の人が出す（その人の番なら成功、番でなければエラーが返る。どちらもホストの再開後に処理される）
  const actor = all.find(p => p.uid === turn && p !== host) ?? all.find(p => p !== host);
  const myTurn = actor.uid === turn;
  const card = actor.v.hand[0].id;
  const pending = actor.net.play([card]);
  await w.server.settle();
  assert.ok(w.server.read(`rooms/${code}/actions/${actor.uid}`), '操作はホストを待っている');
  const h2 = w.player('h', { storage: host.storage, client: host.client });
  assert.deepEqual(await pending, myTurn ? { ok: true } : { ok: false, error: 'あなたの番ではありません' });
  await w.server.settle();
  assert.equal(h2.v.room.hostId, 'h');
  assert.equal(h2.v.pub.turn === undefined, false);
  if (myTurn) {
    assert.deepEqual(h2.v.pub.field.cardIds, [card]);
    assert.equal(JSON.parse(w.server.read(`rooms/${code}/hostState`)).playCounter, 1);
  }
  // 再開したホストも続けて進行できる
  const tp = h2.v.pub.turn === 'h' ? h2 : byId(all, h2.v.pub.turn);
  assert.deepEqual(await tp.net.play([tp.v.hand[0].id]), { ok: true });
});

test('最後まで遊ぶ：結果・見逃された反則・もう一度', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b], all } = await roomWith(w, ['h', 'b'], { maxPlayers: 2 });
  await host.net.startGame();
  await w.server.settle();
  assert.equal(all.reduce((n, p) => n + p.v.hand.length, 0), 27);
  for (let i = 0; i < 200 && host.v.pub.phase !== 'finished'; i++) {
    const tp = byId(all, host.v.pub.turn);
    // 反則でもかまわず、手札の先頭1枚を出す（だれもチャレンジしない）
    const r = host.v.pub.phase === 'lastCall' ? await tp.net.pass() : await tp.net.play([tp.v.hand[0].id]);
    assert.equal(r.ok, true, r.error);
    await w.server.settle();
  }
  assert.equal(host.v.pub.phase, 'finished');
  assert.equal(w.server.read(`rooms/${code}/meta/status`), 'finished');
  assert.equal(b.v.pub.standings.length, 2);
  assert.ok(Array.isArray(b.v.pub.missedFouls));
  assert.ok(b.v.pub.missedFouls.length > 0, '反則が見逃されている');
  // もう一度：ホストだけが始められる
  assert.equal((await b.net.rematch()).ok, false);
  assert.equal((await host.net.rematch()).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/meta/gameNo`), 2);
  assert.equal(b.v.room.status, 'playing');
  assert.equal(b.v.room.gameNo, 2);
  assert.equal(b.v.pub.phase, 'exchange', '2ゲーム目は同じメンバーなのでカード交換から');
  assert.equal(b.v.pub.gameNo, 2);
  assert.equal(all.reduce((n, p) => n + p.v.hand.length, 0), 27);
  // meta だけ先に次のゲームになっても、前のゲームの pub は見せない
  w.server.put(`rooms/${code}/meta/gameNo`, 3);
  await w.server.settle();
  assert.equal(b.v.pub, null);
  assert.deepEqual(b.v.hand, []);
});

test('ゲーム中の退室：席は残り「再接続中」になる', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b] } = await roomWith(w, ['h', 'b']);
  await host.net.startGame();
  await w.server.settle();
  assert.equal((await b.net.leave()).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/members/b/connected`), false);
  assert.equal(host.v.room.members.find(m => m.id === 'b').connected, false);
  const b2 = w.player('b', { client: b.client });
  assert.equal((await b2.net.joinRoom(code, 'B')).rejoined, true);
  await w.server.settle();
  assert.equal(host.v.room.members.find(m => m.id === 'b').connected, true);
});

// ---------- ゲームの打ち切り（ホスト）とホスト不在の救済 ----------
test('ゲーム終了：全員が待機室に戻り、進行中のデータは消え、ルーム・席・members は残る。再開始で新しいゲーム', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b, c], all } = await roomWith(w, ['h', 'b', 'c']);
  await host.net.startGame();
  await w.server.settle();
  // 少し進めておく（hostState・pub が育っている状態）。値のちがう2枚を出して（反則）、チャレンジを当てて公開カードを作る
  const tp = byId(all, host.v.pub.turn);
  const h = tp.v.hand;
  const second = h.find(x => cardValue(x) !== cardValue(h[0]) && !x.joker && !h[0].joker);
  assert.ok(second, '値のちがう2枚がある');
  assert.equal((await tp.net.play([h[0].id, second.id])).ok, true);
  await w.server.settle();
  const challenger = all.find(p => p !== tp);
  assert.equal((await challenger.net.challenge(host.v.pub.lastPlay.playId)).ok, true);
  await w.server.settle();
  assert.ok(Object.values(host.v.pub.revealed ?? {}).flat().length > 0, '公開カードができている');
  assert.ok(w.server.read(`rooms/${code}/pub`) && w.server.read(`rooms/${code}/hostState`));
  // ホスト以外・待機中は終了できない
  assert.deepEqual(await b.net.endGame(), { ok: false, error: 'ゲームを終了できるのはホストだけです' });
  // ホストが終了する
  assert.deepEqual(await host.net.endGame(), { ok: true });
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/meta/status`), 'waiting');
  assert.equal(w.server.read(`rooms/${code}/meta/gameNo`), 1, 'gameNo は進めたまま（次の開始で 2 になる）');
  for (const k of ['pub', 'hostState', 'hands', 'actions']) assert.equal(w.server.read(`rooms/${code}/${k}`), null, `${k} が残っている`);
  assert.equal(w.server.read(`rooms/${code}/members/b/name`), 'B', 'members は残る');
  assert.deepEqual(Object.values(w.server.read(`rooms/${code}/seats`)).sort(), ['b', 'c', 'h'], '席は残る');
  assert.equal(w.server.read(`roomSlots/${w.server.read(`rooms/${code}/meta/slot`)}/code`), code, '枠も残る');
  for (const p of all) {
    assert.equal(p.v.room.status, 'waiting');
    assert.equal(p.v.pub, null);
    assert.deepEqual(p.v.hand, []);
    assert.equal(p.v.room.members.length, 3);
  }
  // 打ち切ったあとに届いた操作は、ゲームが始まっていない扱い
  assert.deepEqual(await b.net.pass(), { ok: false, error: 'ゲームが始まっていません' });
  assert.deepEqual(await host.net.endGame(), { ok: false, error: 'ゲーム中ではありません' });
  // 待機室に戻ると、空席に新しい人が入れる（既存メンバーの席は残る）
  const d = w.player('d');
  assert.equal((await d.net.joinRoom(code, 'D')).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/seats/s3`), 'd');
  // ホストが「ゲーム開始」を押せば新しいゲームが始まる（前の状態は持ち越さない）
  assert.equal((await host.net.startGame()).ok, true);
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/meta/gameNo`), 2);
  for (const p of [...all, d]) {
    assert.equal(p.v.room.status, 'playing');
    assert.equal(p.v.pub.gameNo, 2);
    assert.equal(p.v.pub.field, null, '前のゲームの場が残っていない');
    assert.equal(Object.values(p.v.pub.revealed ?? {}).flat().length, 0, '前のゲームの公開カードが残っていない');
    assert.equal(p.v.pub.lastPlay ?? null, null, '前のゲームの出しが残っていない');
    assert.equal(p.v.pub.phase, 'playing');
  }
  assert.equal([...all, d].reduce((n, p) => n + p.v.hand.length, 0), 54, '4人なら54枚を配り直す');
  // 新しいゲームも続けて進行できる
  const p2 = byId([...all, d], host.v.pub.turn);
  assert.equal((await p2.net.play([p2.v.hand[0].id])).ok, true);
});

test('ゲーム終了：待機中・結果画面では終了できない。ローカルのホスト権限は net 側でも確かめる', async t => {
  const w = makeWorld(t);
  const { host, all } = await roomWith(w, ['h', 'b']);
  assert.deepEqual(await host.net.endGame(), { ok: false, error: 'ゲーム中ではありません' });
  await host.net.startGame();
  await w.server.settle();
  assert.equal((await all[1].net.endGame()).ok, false);
  assert.equal(host.v.room.status, 'playing', 'ホスト以外の終了は何も変えない');
});

test('disconnectedAt：切れるとサーバ時刻が書かれ、戻ると消える。つながっている間は無い', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b] } = await roomWith(w, ['h', 'b']);
  assert.equal(w.server.read(`rooms/${code}/members/h/disconnectedAt`), null);
  assert.equal(w.server.read(`rooms/${code}/members/h/connected`), true);
  host.client.goOffline();
  await w.server.settle();
  const at = w.server.read(`rooms/${code}/members/h/disconnectedAt`);
  assert.equal(typeof at, 'number', 'サーバ時刻が入る');
  assert.equal(w.server.read(`rooms/${code}/members/h/connected`), false);
  const hm = b.v.room.members.find(m => m.id === 'h');
  assert.equal(hm.connected, false);
  assert.equal(hm.disconnectedAt, at);
  host.client.goOnline();
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/members/h/disconnectedAt`), null, '戻ったら消える');
  assert.equal(w.server.read(`rooms/${code}/members/h/connected`), true);
  assert.equal('disconnectedAt' in b.v.room.members.find(m => m.id === 'h'), false);
  // 退室したあとに、切断の予約が残ってルームを汚さない
  await b.net.leave();
  await w.server.settle();
  b.client.goOffline();
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/members/b`), null);
});

test('ホスト不在：60秒たつまで削除できず（画面側も、ルールも）、60秒で参加者がルームを削除できる', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b, c] } = await roomWith(w, ['h', 'b', 'c']);
  await host.net.startGame();
  await w.server.settle();
  const slot = w.server.read(`rooms/${code}/meta/slot`);
  // ホストがつながっている間は何も出ない・削除もできない
  assert.deepEqual(c.net.hostStatus(), { gone: false, since: null, canDelete: false });
  assert.equal((await c.net.closeAbandoned()).error, 'ホストはつながっています');
  assert.deepEqual(host.net.hostStatus(), { gone: false, since: null, canDelete: false }, 'ホスト本人には出ない');
  // ホストが落ちる
  host.client.goOffline();
  await w.server.settle();
  const since = w.server.read(`rooms/${code}/members/h/disconnectedAt`);
  assert.deepEqual(c.net.hostStatus(), { gone: true, since, canDelete: false });
  // 60秒未満：画面側も、ルール（サーバ）も拒否する
  w.server.clock = since + HOST_ABSENT_MS - 1;
  assert.equal(c.net.hostStatus().canDelete, false);
  assert.equal((await c.net.closeAbandoned()).error, 'ホストが戻るのを、もう少し待ってください');
  await assert.rejects(c.client.backend.remove(`rooms/${code}`), { code: 'PERMISSION_DENIED' });
  assert.ok(w.server.read(`rooms/${code}/meta`), 'ルームは残っている');
  // ちょうど60秒：削除できる
  w.server.clock = since + HOST_ABSENT_MS;
  assert.equal(c.net.hostStatus().canDelete, true);
  assert.deepEqual(await c.net.closeAbandoned(), { ok: true });
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}`), null, 'ルームが消える');
  assert.ok(w.server.read(`roomSlots/${slot}`), '枠はホストしか消せない：拒否されても放置（4時間で期限切れ）');
  // 削除した人は、トップに戻る。ほかの人は「ホストがルームを閉じました」
  assert.equal(c.v.room, null);
  assert.equal(c.storage.getItem(ROOM_STORAGE_KEY), null);
  assert.equal(c.v.conn.message, ROOM_DELETED_MESSAGE);
  assert.equal(b.v.room, null);
  assert.equal(b.v.conn.message, ROOM_CLOSED_MESSAGE);
});

test('ホスト不在：戻ってくれば表示は消え、60秒たっていても削除できない。メンバーでない人は削除できない', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b] } = await roomWith(w, ['h', 'b']);
  await host.net.startGame();
  await w.server.settle();
  host.client.goOffline();
  await w.server.settle();
  const since = w.server.read(`rooms/${code}/members/h/disconnectedAt`);
  w.server.clock = since + HOST_ABSENT_MS + 5000;
  assert.equal(b.net.hostStatus().canDelete, true);
  // ルームに入っていない人（メンバーでない人）は、60秒たっていても削除できない
  const x = w.player('x');
  await x.net.ready;
  await assert.rejects(x.client.backend.remove(`rooms/${code}`), { code: 'PERMISSION_DENIED' });
  // ホストが戻る（リロードなど）：connected が true・disconnectedAt が消え、ゲームは続きから進む
  host.client.goOnline();
  await w.server.settle();
  assert.equal(b.net.hostStatus().gone, false);
  assert.equal((await b.net.closeAbandoned()).error, 'ホストはつながっています');
  await assert.rejects(b.client.backend.remove(`rooms/${code}`), { code: 'PERMISSION_DENIED' });
  assert.equal(host.v.pub.phase, 'playing');
  assert.equal((await byId([host, b], host.v.pub.turn).net.play([byId([host, b], host.v.pub.turn).v.hand[0].id])).ok, true);
});

test('ホスト不在：端末の時計が進んでいて画面が「削除できる」と思っても、ルール（サーバ）が拒否すれば削除されず、ルームに残る', async t => {
  const w = makeWorld(t);
  const { code, host } = await roomWith(w, ['h']);
  const c = w.player('c', { now: () => w.server.clock + 30000 });   // この端末の時計は30秒進んでいる
  assert.equal((await c.net.joinRoom(code, 'C')).ok, true);
  await w.server.settle();
  await host.net.startGame();
  await w.server.settle();
  host.client.goOffline();
  await w.server.settle();
  const since = w.server.read(`rooms/${code}/members/h/disconnectedAt`);
  w.server.clock = since + 40000;   // 本当は40秒。端末の時計では70秒
  assert.equal(c.net.hostStatus().canDelete, true);
  const r = await c.net.closeAbandoned();
  assert.equal(r.ok, false);
  assert.match(r.error, /^ルームを削除できませんでした/);
  await w.server.settle();
  assert.ok(w.server.read(`rooms/${code}/meta`), 'ルームは残る');
  assert.equal(c.v.room?.code, code, 'ルームに残ったまま');
});

// ---------- カード交換（2ゲーム目から） ----------
async function playToEndNet(w, host, players) {
  for (let i = 0; i < 400 && host.v.pub.phase !== 'finished'; i++) {
    const tp = byId(players, host.v.pub.turn);
    const r = host.v.pub.phase === 'lastCall' ? await tp.net.pass() : await tp.net.play([tp.v.hand[0].id]);
    assert.equal(r.ok, true, r.error);
    await w.server.settle();
  }
  assert.equal(host.v.pub.phase, 'finished');
  return host.v.pub.finished.slice();
}

test('カード交換：もう一度で交換の場面。中身は当人だけ（hands/{uid}）、pub には組と済んだかだけ。不正な give は断る', async t => {
  const w = makeWorld(t);
  const { code, host, all } = await roomWith(w, ['h', 'b', 'c'], { maxPlayers: 3 });
  await host.net.startGame();
  await w.server.settle();
  assert.equal(host.v.pub.exchange, null, '1ゲーム目は交換なし');
  const rank = await playToEndNet(w, host, all);
  assert.equal((await host.net.rematch()).ok, true);
  await w.server.settle();
  const [rich, mid, poor] = rank.map(id => byId(all, id));
  for (const p of all) {
    assert.equal(p.v.pub.phase, 'exchange');
    assert.deepEqual(p.v.pub.exchange, { pairs: [{ rich: rich.uid, poor: poor.uid, count: 1, done: false }] });
    assert.equal(p.v.pub.turn, null);
  }
  assert.equal(all.reduce((n, p) => n + p.v.hand.length, 0), 27, '交換しても合計は27枚');
  // 交換の中身は当人だけ
  assert.equal(rich.v.exchange.got.length, 1);
  assert.deepEqual(rich.v.exchange.gave, []);
  assert.deepEqual(poor.v.exchange.gave, rich.v.exchange.got, '下位から取られた札 = 上位がもらった札');
  assert.equal(mid.v.exchange, null);
  assert.equal(rich.v.hand[rich.v.hand.length - 1].id, rich.v.exchange.got[0], 'もらったカードは手札の右端');
  assert.ok(Array.isArray(JSON.parse(w.server.read(`rooms/${code}/hands/${mid.uid}`))), '交換のない人の手札はふつうの配列');
  // pub に手札・カードIDが載らない
  const pubText = w.server.read(`rooms/${code}/pub`);
  for (const p of all) for (const c of p.v.hand) assert.ok(!pubText.includes(c.id), `${c.id} が pub に載っている`);
  // 不正な give は断られ、状態は変わらない
  const hs = w.server.read(`rooms/${code}/hostState`);
  assert.deepEqual(await poor.net.give([poor.v.hand[0].id]), { ok: false, error: 'あなたが渡すカードはありません' }, '下位の人');
  assert.deepEqual(await mid.net.give([mid.v.hand[0].id]), { ok: false, error: 'あなたが渡すカードはありません' }, '組でない人');
  assert.deepEqual(await rich.net.give(rich.v.hand.slice(0, 2).map(c => c.id)), { ok: false, error: '渡すカードを1枚選んでください' });
  assert.deepEqual(await rich.net.give([poor.v.hand[0].id]), { ok: false, error: '手札にないカードです' }, '他人の札');
  assert.deepEqual(await rich.net.play([rich.v.hand[0].id]), { ok: false, error: 'いまは出せません' });
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/hostState`), hs, '拒否で状態は変わらない');
  // 上位が渡す → 本番。最初の手番は前の最下位
  const give = rich.v.hand[0].id;
  assert.deepEqual(await rich.net.give([give]), { ok: true });
  await w.server.settle();
  for (const p of all) {
    assert.equal(p.v.pub.phase, 'playing');
    assert.equal(p.v.pub.turn, poor.uid);
    assert.equal(p.v.pub.exchange, null);
    assert.equal(p.v.exchange, null);
    assert.ok(Array.isArray(JSON.parse(w.server.read(`rooms/${code}/hands/${p.uid}`))), '本番では手札はふつうの配列に戻る');
  }
  assert.equal(poor.v.hand[poor.v.hand.length - 1].id, give, '渡したカードは相手の手札の右端');
  assert.equal(all.reduce((n, p) => n + p.v.hand.length, 0), 27);
  assert.deepEqual(await rich.net.give([rich.v.hand[0].id]), { ok: false, error: 'いまはカードを渡せません' }, '二重の give');
  // 他人の手札を一度も読まない
  for (const p of all) {
    for (const { path } of p.client.readLog) {
      const m = path.match(/\/hands\/([^/]+)/);
      if (m) assert.equal(m[1], p.uid, `${p.uid} が ${path} を読んだ`);
    }
  }
  // 本番はふつうに進む
  assert.equal((await poor.net.play([poor.v.hand[0].id])).ok, true);
});

test('カード交換：結果画面で人が抜けたら、もう一度は交換なしで始まる', async t => {
  const w = makeWorld(t);
  const { host, others: [b, c], all } = await roomWith(w, ['h', 'b', 'c'], { maxPlayers: 3 });
  await host.net.startGame();
  await w.server.settle();
  await playToEndNet(w, host, all);
  assert.equal((await c.net.leave()).ok, true);
  await w.server.settle();
  assert.equal((await host.net.rematch()).ok, true);
  await w.server.settle();
  for (const p of [host, b]) {
    assert.equal(p.v.pub.phase, 'playing', 'メンバーが変わったので交換なし');
    assert.equal(p.v.pub.exchange, null);
    assert.equal(p.v.exchange, null);
  }
  assert.equal(host.v.hand.length + b.v.hand.length, 27);
});

test('カード交換：交換中でもホストは「ゲームを終了する」で待機室に戻せる。ホスト不在の帯も出る', async t => {
  const w = makeWorld(t);
  const { code, host, others: [b], all } = await roomWith(w, ['h', 'b'], { maxPlayers: 2 });
  await host.net.startGame();
  await w.server.settle();
  await playToEndNet(w, host, all);
  await host.net.rematch();
  await w.server.settle();
  assert.equal(b.v.pub.phase, 'exchange');
  // ホストが落ちれば、ほかの人の画面の救済が動く（交換中も）
  host.client.goOffline();
  await w.server.settle();
  assert.equal(b.net.hostStatus().gone, true);
  assert.deepEqual(await b.net.give([b.v.hand[0].id]), { ok: false, error: 'ホストが再接続中です。少し待ってください' });
  host.client.goOnline();
  await w.server.settle();
  assert.deepEqual(await b.net.endGame(), { ok: false, error: 'ゲームを終了できるのはホストだけです' });
  assert.deepEqual(await host.net.endGame(), { ok: true });
  await w.server.settle();
  assert.equal(w.server.read(`rooms/${code}/meta/status`), 'waiting');
  for (const k of ['pub', 'hostState', 'hands', 'actions']) assert.equal(w.server.read(`rooms/${code}/${k}`), null);
  for (const p of all) { assert.equal(p.v.pub, null); assert.equal(p.v.exchange, null); }
  // 待機室からの開始は1ゲーム目と同じ（交換なし）
  await host.net.startGame();
  await w.server.settle();
  assert.equal(b.v.pub.phase, 'playing');
});

test('toGameAction / parseHand：give は cardIds つき。手札は配列でも交換つきの形でも読め、細工したIDは捨てる', async () => {
  const { parseHand } = await import('../js/net.js');
  assert.deepEqual(toGameAction({ uid: 'a', type: 'give', cardIds: { 0: 'J1' } }).action, { type: 'give', pid: 'a', cardIds: ['J1'] });
  assert.equal(toGameAction({ uid: 'a', type: 'give', cardIds: [1] }).error, '不明なカードです');
  assert.deepEqual(parseHand('["s1-sin30"]'), { ids: ['s1-sin30'], exchange: null });
  assert.deepEqual(parseHand(JSON.stringify({ hand: ['J1'], got: ['s1-sin30', '<img>'], gave: 'x' })), { ids: ['J1'], exchange: { got: ['s1-sin30'], gave: [] } });
  assert.deepEqual(parseHand('{"x":1}'), { ids: null, exchange: null });
  assert.deepEqual(parseHand(null), { ids: null, exchange: null });
});
