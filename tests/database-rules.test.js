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
  // 27枚は人数に関係なく選べる。54枚は4人以上だけ
  assert.doesNotMatch(r.meta.settings.deckSize['.validate'], /27 && newData\.parent/);
  has(r.meta.settings.deckSize['.validate'], "newData.val() === 54 && newData.parent().child('maxPlayers').val() >= 4");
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
  // zeroCut は廃止した機能。古い版のクライアントが書いても作れるよう、任意の項目として型の検証だけ残している
  has(r.meta.settings.zeroCut['.validate'], 'isBoolean');
  assert.ok(!r.meta.settings['.validate'].includes('zeroCut'), '必須項目の一覧には zeroCut を入れない');
  assert.equal(r.meta.settings.$other['.validate'], false);
  has(r.members.$uid.connected['.validate'], 'isBoolean');
  has(r.pub['.validate'], 'isString');
  has(r.hands.$uid['.validate'], 'length <= ');
  has(r.results.$uid.$key.error['.validate'], 'length <= 200');
});

// ---------- 追加：ゲームの打ち切り・ホスト不在（60秒）のルール ----------
test('⑫ ホスト不在の削除と disconnectedAt・status を waiting に戻す条件が、ルールの文に現れている', () => {
  const r = room();
  const w = r['.write'];
  has(w, "data.child('members').child(auth.uid).exists()");
  has(w, "data.child('members').child(data.child('meta/hostUid').val()).child('connected').val() === false");
  has(w, "child('disconnectedAt').isNumber()");
  has(w, '>= 60000');
  has(r.members.$uid.disconnectedAt['.validate'], 'newData.isNumber() && newData.val() === now');
  has(r.meta.status['.validate'], "newData.val() !== 'waiting'");
  has(r.meta.status['.validate'], "root.child('rooms').child($code).child('meta/hostUid').val() === auth.uid");
});

// ---- ルールのシミュレータ（database.rules.json の式を、そのまま JS として評価する） ----
// Realtime Database の評価を、このルールで使っている範囲でまねる：
//   .write は書き込み先とその親のどれかが true なら許可 / .validate は書いたデータとその子孫（と親）が全部 true
//   エラーになった式は false / .validate の無い場所は許可 / $で始まるキーはワイルドカード
Object.defineProperty(String.prototype, 'matches', { value(re) { return re.test(String(this)); }, configurable: true });

class Snap {
  constructor(root, path) { this.root = root; this.path = path; }
  get() {
    let n = this.root;
    for (const s of this.path) {
      if (n == null || typeof n !== 'object') return null;
      n = n[s];
      if (n === undefined) return null;
    }
    return n;
  }
  child(p) { return new Snap(this.root, [...this.path, ...String(p).split('/').filter(Boolean)]); }
  parent() { return new Snap(this.root, this.path.slice(0, -1)); }
  val() { return this.get(); }
  exists() { return this.get() !== null; }
  isString() { return typeof this.get() === 'string'; }
  isNumber() { return typeof this.get() === 'number'; }
  isBoolean() { return typeof this.get() === 'boolean'; }
  hasChildren(keys) {
    const v = this.get();
    if (v === null || typeof v !== 'object') return false;
    return !keys || keys.every(k => v[k] !== undefined && v[k] !== null);
  }
}

const SV = { '.sv': 'timestamp' };
const segsOf = p => String(p).split('/').filter(Boolean);
const resolveSv = (v, now) => {
  if (v && typeof v === 'object') {
    if (v['.sv'] === 'timestamp') return now;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveSv(x, now)]));
  }
  return v;
};
function setAt(root, path, value) {
  const copy = JSON.parse(JSON.stringify(root));
  if (!path.length) return value ?? {};
  let n = copy;
  const stack = [];
  for (const s of path.slice(0, -1)) {
    if (n[s] == null || typeof n[s] !== 'object') { if (value === null) return copy; n[s] = {}; }
    stack.push([n, s]);
    n = n[s];
  }
  const last = path[path.length - 1];
  if (value === null) delete n[last]; else n[last] = value;
  for (let i = stack.length - 1; i >= 0; i--) {
    const [p, k] = stack[i];
    if (Object.keys(p[k]).length === 0) delete p[k]; else break;
  }
  return copy;
}
function pick(node, key) {
  if (node && Object.hasOwn(node, key) && !key.startsWith('.')) return [node[key], {}];
  const w = Object.keys(node || {}).find(k => k.startsWith('$'));
  return w ? [node[w], { [w]: key }] : [null, {}];
}
function evalRule(expr, ctx, vars) {
  if (typeof expr === 'boolean') return expr;
  try {
    const names = Object.keys(vars);
    return new Function('data', 'newData', 'root', 'auth', 'now', ...names, `return (${expr});`)(
      ctx.data, ctx.newData, ctx.root, ctx.auth, ctx.now, ...names.map(n => vars[n])) === true;
  } catch { return false; }
}

/** uid が path に value を書けるか。{ ok, why } */
function attempt(db, uid, path, value, { now = NOW, skipWrite = false } = {}) {
  const ss = segsOf(path);
  const nv = value === null ? null : resolveSv(value, now);
  const next = setAt(db, ss, nv);
  const auth = { uid };
  const ctxAt = loc => ({ data: new Snap(db, loc), newData: new Snap(next, loc), root: new Snap(db, []), auth, now });
  const rules = JSON.parse(text).rules;
  // 書き込み先までのルールの道すじ（親から子へ）。ルールが無い場所で切れる
  const chain = [[rules, {}, []]];
  for (let i = 0; i < ss.length; i++) {
    const [rn, vs] = chain[chain.length - 1];
    const [cn, cv] = pick(rn, ss[i]);
    if (!cn) break;
    chain.push([cn, { ...vs, ...cv }, ss.slice(0, i + 1)]);
  }
  // 1. .write（書き込み先までの道のどこかで true）
  const allowed = skipWrite || chain.some(([rn, vs, loc]) => rn['.write'] !== undefined && evalRule(rn['.write'], ctxAt(loc), vs));
  if (!allowed) return { ok: false, why: 'write' };
  // 2. .validate：書いた場所より上（データがあるもの）と、書いた場所とその子孫
  const check = (rn, vs, loc) => {
    const snap = new Snap(next, loc);
    if (!snap.exists()) return true;
    if (rn['.validate'] !== undefined && !evalRule(rn['.validate'], ctxAt(loc), vs)) return false;
    const v = snap.get();
    if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        const [cn, cv] = pick(rn, k);
        if (cn && !check(cn, { ...vs, ...cv }, [...loc, k])) return false;
      }
    }
    return true;
  };
  for (const [rn, vs, loc] of chain.slice(0, -1)) {
    if (new Snap(next, loc).exists() && rn['.validate'] !== undefined && !evalRule(rn['.validate'], ctxAt(loc), vs)) return { ok: false, why: 'validate' };
  }
  const [lastNode, lastVars, lastLoc] = chain[chain.length - 1];
  if (chain.length - 1 === ss.length) {
    if (!check(lastNode, lastVars, lastLoc)) return { ok: false, why: 'validate' };
  }
  return { ok: true };
}
/** update()（複数の場所をまとめて書く）：全部通るときだけ書く */
function attemptAll(db, uid, writes, opt) {
  let cur = db;
  for (const [p, v] of Object.entries(writes)) {
    const r = attempt(cur, uid, p, v, opt);
    if (!r.ok) return { ...r, path: p };
    cur = setAt(cur, segsOf(p), v === null ? null : resolveSv(v, opt?.now ?? NOW));
  }
  return { ok: true };
}

const NOW = 1_800_000_000_000;
const SEC = 1000;
/** ルーム 1234：ホスト H（切断中）と参加者 B。H の切断は H の disconnectedAt の時刻 */
function world({ hostConnected = false, goneFor = 60 * SEC, hostRow = {} } = {}) {
  const hostMember = { name: 'H', seat: 's0', connected: hostConnected, joinedAt: NOW - 90000, ...hostRow };
  if (goneFor !== null && !('disconnectedAt' in hostRow)) hostMember.disconnectedAt = NOW - goneFor;
  return {
    roomSlots: { 3: { code: '1234', hostUid: 'H', at: NOW - 10000 } },
    rooms: {
      1234: {
        meta: { hostUid: 'H', settings: { maxPlayers: 3, deckSize: 27, hint: 'none', revolution: true }, status: 'playing', createdAt: NOW - 100000, gameNo: 1, slot: '3' },
        seats: { s0: 'H', s1: 'B' },
        members: { H: hostMember, B: { name: 'B', seat: 's1', connected: true, joinedAt: NOW - 80000 } },
        pub: '{}', hostState: '{}', hands: { H: '[]', B: '[]' },
      },
    },
  };
}
const ok = r => assert.equal(r.ok, true, `許可されるはずが拒否: ${JSON.stringify(r)}`);
const ng = r => assert.equal(r.ok, false, '拒否されるはずが許可された');

test('シミュレータ自体：既存の動き（ホストの削除は通る・他人の削除は枠がまだ指していれば拒否）', () => {
  ok(attempt(world({ goneFor: null }), 'H', 'rooms/1234', null));
  ng(attempt(world({ goneFor: null, hostConnected: true }), 'B', 'rooms/1234', null));
  ng(attempt(world(), 'B', 'rooms/1234/pub', '{"x":1}'));
  ok(attempt(world(), 'H', 'rooms/1234/pub', '{"x":1}'));
});

test('ホスト不在の削除：60秒未満は拒否、ちょうど60秒と60秒以上は許可（参加者）', () => {
  ng(attempt(world({ goneFor: 59 * SEC }), 'B', 'rooms/1234', null));
  ng(attempt(world({ goneFor: 60 * SEC - 1 }), 'B', 'rooms/1234', null));
  ok(attempt(world({ goneFor: 60 * SEC }), 'B', 'rooms/1234', null));
  ok(attempt(world({ goneFor: 61 * SEC }), 'B', 'rooms/1234', null));
  ok(attempt(world({ goneFor: 3600 * SEC }), 'B', 'rooms/1234', null));
});

test('ホスト不在の削除：connected が true・disconnectedAt が無い／数でない・メンバーでない人・削除以外は拒否', () => {
  ng(attempt(world({ hostConnected: true, goneFor: 120 * SEC }), 'B', 'rooms/1234', null));
  ng(attempt(world({ goneFor: null }), 'B', 'rooms/1234', null));
  ng(attempt(world({ hostRow: { disconnectedAt: 'ずっと前' } }), 'B', 'rooms/1234', null));
  ng(attempt(world({ hostRow: { disconnectedAt: 1 } }), 'C', 'rooms/1234', null));
  ng(attempt(world({ goneFor: 120 * SEC }), 'C', 'rooms/1234', null));
  // 削除ではなく上書き・一部の書き換えは、ホスト不在でも参加者はできない
  ng(attempt(world({ goneFor: 120 * SEC }), 'B', 'rooms/1234/pub', null));
  ng(attempt(world({ goneFor: 120 * SEC }), 'B', 'rooms/1234/meta/status', 'waiting'));
  ng(attempt(world({ goneFor: 120 * SEC }), 'B', 'rooms/1234/hostState', 'x'));
  // 枠はホスト以外は消せない（ルーム側の削除だけが通る。枠は4時間で期限切れになる）
  ng(attempt(world({ goneFor: 120 * SEC }), 'B', 'roomSlots/3', null));
});

test('status を waiting に戻す書き込みはホストだけ（ゲームの打ち切り）', () => {
  const w = world({ hostConnected: true, goneFor: null });
  ok(attempt(w, 'H', 'rooms/1234/meta/status', 'waiting'));
  ng(attempt(w, 'B', 'rooms/1234/meta/status', 'waiting'));
  ng(attempt(w, 'C', 'rooms/1234/meta/status', 'waiting'));
  // .write を通っても、status の .validate がホスト以外の「waiting に戻す」を止める
  ng(attempt(w, 'B', 'rooms/1234/meta/status', 'waiting', { skipWrite: true }));
  ok(attempt(w, 'H', 'rooms/1234/meta/status', 'waiting', { skipWrite: true }));
  // 進める向き（playing / finished）は検証では止めない（書けるかは .write で決まる）
  ok(attempt(w, 'B', 'rooms/1234/meta/status', 'finished', { skipWrite: true }));
  // ホストの打ち切り：net.js の update と同じ書き込みがまとめて通る
  ok(attemptAll(w, 'H', { 'rooms/1234/meta/status': 'waiting', 'rooms/1234/pub': null, 'rooms/1234/hands': null, 'rooms/1234/hostState': null, 'rooms/1234/actions': null }));
  // 待機室に戻ったあとの新しい人は、空席に入れる。既存メンバーの席は残る
  const back = setAt(w, ['rooms', '1234', 'meta', 'status'], 'waiting');
  ok(attempt(back, 'C', 'rooms/1234/seats/s2', 'C'));
  ng(attempt(back, 'C', 'rooms/1234/seats/s1', 'C'));
  ok(attempt(setAt(back, ['rooms', '1234', 'seats', 's2'], 'C'), 'C', 'rooms/1234/members/C', { name: 'C', seat: 's2', connected: true, joinedAt: SV }));
  ng(attempt(w, 'C', 'rooms/1234/seats/s2', 'C'));
});

test('disconnectedAt：本人がサーバ時刻（now）だけ書ける。過去の時刻・他人の分・数以外は拒否。消すのは本人', () => {
  const w = world({ hostConnected: true, goneFor: null });
  ok(attempt(w, 'H', 'rooms/1234/members/H/disconnectedAt', SV));
  ok(attempt(w, 'H', 'rooms/1234/members/H/disconnectedAt', NOW));
  ng(attempt(w, 'H', 'rooms/1234/members/H/disconnectedAt', NOW - 120 * SEC));
  ng(attempt(w, 'H', 'rooms/1234/members/H/disconnectedAt', 1));
  ng(attempt(w, 'H', 'rooms/1234/members/H/disconnectedAt', NOW + 1));
  ng(attempt(w, 'H', 'rooms/1234/members/H/disconnectedAt', '今'));
  ng(attempt(w, 'B', 'rooms/1234/members/H/disconnectedAt', SV));
  ng(attempt(w, 'B', 'rooms/1234/members/H/disconnectedAt', NOW - 120 * SEC));
  ng(attempt(w, 'C', 'rooms/1234/members/H/disconnectedAt', SV));
  // 参加者の過去の時刻でホスト不在を偽装することもできない
  ng(attempt(w, 'B', 'rooms/1234/members/H/connected', false));
  const gone = world();
  ok(attempt(gone, 'H', 'rooms/1234/members/H/disconnectedAt', null));
  ng(attempt(gone, 'B', 'rooms/1234/members/H/disconnectedAt', null));
  // 戻ってきたとき：net.js の markConnected と同じ書き込み
  ok(attemptAll(gone, 'H', { 'rooms/1234/members/H/connected': true, 'rooms/1234/members/H/disconnectedAt': null }));
  // 戻ったあとは、60秒たっていても参加者は削除できない
  ng(attempt(setAt(setAt(gone, ['rooms', '1234', 'members', 'H', 'connected'], true), ['rooms', '1234', 'members', 'H', 'disconnectedAt'], null), 'B', 'rooms/1234', null));
});

// ---------- 設定の zeroCut（0切り廃止）：あっても無くても部屋が作れる ----------
/** ホスト H が部屋 7777 を作る：枠 5 を確保してある世界で、meta を書く */
function createWorld() {
  return { roomSlots: { 5: { code: '7777', hostUid: 'H', at: NOW - 1000 } } };
}
const metaWith = settings => ({ hostUid: 'H', settings, status: 'waiting', createdAt: SV, slot: '5' });
const BASE = { maxPlayers: 3, deckSize: 27, hint: 'figure', revolution: true };

test('meta/settings：zeroCut なしで部屋が作れる（新しい版）', () => {
  ok(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith({ ...BASE })));
});

test('meta/settings：zeroCut ありでも部屋が作れる（キャッシュに残った古い版の互換）', () => {
  ok(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith({ ...BASE, zeroCut: true })));
  ok(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith({ ...BASE, zeroCut: false })));
});

test('meta/settings：zeroCut は真偽値だけ。必須項目が欠けたり、知らない項目があれば拒否のまま', () => {
  ng(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith({ ...BASE, zeroCut: 'はい' })));
  ng(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith({ ...BASE, zeroCut: 1 })));
  ng(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith({ ...BASE, extra: true })));
  const { revolution, ...noRevolution } = BASE;
  ng(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith(noRevolution)));
  const { hint, ...noHint } = BASE;
  ng(attempt(createWorld(), 'H', 'rooms/7777/meta', metaWith(noHint)));
  // 他人は作れない
  ng(attempt(createWorld(), 'B', 'rooms/7777/meta', metaWith({ ...BASE })));
});

// ---------- カード交換の操作 give（追加のみ。古い版の play / pass / challenge はそのまま） ----------
test('actions の type：give が許可され、知らない type は拒否のまま。cardIds は4枚（0〜3）まで', () => {
  const w = world({ hostConnected: true, goneFor: null });
  const at = 'rooms/1234/actions/B/k1';
  has(room().actions.$uid.$key.type['.validate'], 'play|pass|challenge|give');
  ok(attempt(w, 'B', at, { type: 'give', cardIds: ['s1-sin30', 'J1'], at: SV }));
  ok(attempt(w, 'B', at, { type: 'give', cardIds: ['s1-sin30'], at: SV }));
  for (const type of ['play', 'pass', 'challenge']) ok(attempt(w, 'B', at, { type, at: SV }), `${type} は今までどおり`);
  ok(attempt(w, 'B', at, { type: 'challenge', playId: 3, at: SV }));
  for (const type of ['hack', 'gives', 'give ', 'GIVE', '']) ng(attempt(w, 'B', at, { type, at: SV }));
  ng(attempt(w, 'B', at, { type: 'give', cardIds: ['a', 'b', 'c', 'd', 'e'], at: SV }), '5枚目（$i=4）は拒否');
  ng(attempt(w, 'B', at, { type: 'give', cardIds: ['s1-sin30-xxxxxxxx'], at: SV }), '長すぎるID');
  ng(attempt(w, 'B', at, { type: 'give', cardIds: ['J1'], at: 1 }), '時刻の偽装');
  ng(attempt(w, 'C', 'rooms/1234/actions/B/k1', { type: 'give', cardIds: ['J1'], at: SV }), '他人の操作');
  ng(attempt(w, 'B', at, { type: 'give', cardIds: ['J1'], at: SV, to: 'H' }), '知らない項目');
});
