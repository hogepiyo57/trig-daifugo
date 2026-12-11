// 三角比大富豪 — オンライン用アダプタ（Firebase Realtime Database・ホスト権威）
// ui.js から見た口は local-net.js と同じ（subscribe / createRoom / joinRoom / leave / startGame / rematch / play / pass / challenge）。
//
// Firebase への依存は「backend」（js/firebase-backend.js）1か所に閉じ込める。
// テストでは backend をメモリ上の偽実装（tests/fake-firebase.js）に差し替える。
//
// ルームの枠（roomSlots/{0〜9}）
//   { code:'4桁', hostUid, at:サーバ時刻 }  同時に存在できるルームは10個まで。
//   だれも読めない（4時間を過ぎた期限切れの枠だけは読める）。確保できたかは書き込みの成否で判断する。
//   空き・期限切れの枠だけを確保でき、消せるのは確保した本人だけ。
//
// データ構造（rooms/{code}/…）
//   meta            { hostUid, settings, status:'waiting'|'playing'|'finished', createdAt, gameNo, slot:'0'〜'9' }
//   seats/s0〜s4    席を確保した人の uid（定員はこの席の数で決まる）
//   members/{uid}   { name, seat:'s0'〜's4', connected, joinedAt, disconnectedAt? }
//                   disconnectedAt：接続が切れた時刻（サーバ時刻）。つながっている間は無い。ホストの分は「ホスト不在の救済」に使う
//   pub             publicState() の JSON 文字列（ホストだけが書く）
//   hands/{uid}     本人の手札（カードIDの配列）の JSON 文字列（本人だけが読む・ホストだけが書く）
//                   カード交換の場面で組に入っている人だけ { hand:[…], got:[…], gave:[…] }（もらった・渡したカード）の形にする
//   hostState       ゲームの全状態の JSON 文字列（ホストだけが読み書き）
//   actions/{uid}/{key}  { type:'play'|'pass'|'challenge'|'give', cardIds?, playId?, at:サーバ時刻 }（本人が書き、ホストが読んで消す）
//   results/{uid}/{key}  { ok, error? }（ホストが書き、本人が読んで消す）
//
// subscribe(cb) で受け取る view:
//   { room, me, pub, hand, exchange, conn }
//   exchange: カード交換の場面で、自分がもらった・渡したカードのID { got, gave }（形を確かめたIDだけ）。ほかは null
//   room: { code, hostId, settings, status, gameNo, members:[{id,name,seat,connected}] } | null
//   conn: { ready, online, error, message, kind, seq }（通信の状態とお知らせ）
import { createGame, applyAction, publicState, handOf, normalizeSettings, privateExchange } from './game.js';
import { safeCard } from './safe-view.js';

export const NET_KIND = 'firebase';
export const ROOM_STORAGE_KEY = 'sankakuhi-daifugo.roomCode';
export const NAME_MAX = 10;
export const CODE_RE = /^[1-9]\d{3}$/;
/** 同時に存在できるルームの数（roomSlots/0〜9） */
export const SLOT_COUNT = 10;
export const ROOMS_FULL_MESSAGE = 'いま使えるルームがいっぱいです。しばらくしてからもう一度試してください';
export const ROOM_CLOSED_MESSAGE = 'ホストがルームを閉じました';
export const ROOM_DELETED_MESSAGE = 'ルームを削除しました';
/** ホストの接続が切れてから、ほかの参加者がルームを削除できるようになるまでの時間（database.rules.json の 60000 と同じ） */
export const HOST_ABSENT_MS = 60000;
const slotPath = n => `roomSlots/${n}`;
const ACTION_TYPES = ['play', 'pass', 'challenge', 'give'];

const parseJson = s => {
  if (typeof s !== 'string') return null;
  try { return JSON.parse(s); } catch { return null; }
};

/** hands/{uid} に置く文字列：ふだんはカードIDの配列。交換の場面で組に入っている人だけ、もらった・渡したカードも添える */
export function handJson(g, id) {
  const ids = g.hands[id] || [];
  const ex = privateExchange(g, id);
  return JSON.stringify(ex ? { hand: ids, got: ex.got, gave: ex.gave } : ids);
}

/** hands/{uid} の中身を読む（配列でも、交換つきの形でも）。{ ids, exchange } */
export function parseHand(v) {
  const j = parseJson(v);
  if (Array.isArray(j)) return { ids: j, exchange: null };
  if (j && typeof j === 'object' && Array.isArray(j.hand)) {
    const ok = x => (Array.isArray(x) ? x.filter(id => safeCard(id)) : []);
    return { ids: j.hand, exchange: { got: ok(j.got), gave: ok(j.gave) } };
  }
  return { ids: null, exchange: null };
}
/** pub に置く文字列：publicState() に、何回目のゲームか（gameNo）を添える */
const pubJson = (g, gameNo) => JSON.stringify({ ...publicState(g), gameNo });
const errText = e => (e && (e.code || e.message)) || String(e);
const seatNo = seat => Number(String(seat ?? '').replace(/^s/, ''));

/** actions/{uid}/{key} の中身を、サーバ時刻 at の早い順（同時刻ならキー順）に並べる */
export function orderActions(val) {
  const list = [];
  for (const [uid, byKey] of Object.entries(val || {})) {
    if (!byKey || typeof byKey !== 'object') continue;
    for (const [key, a] of Object.entries(byKey)) {
      list.push({ ...(a && typeof a === 'object' ? a : {}), uid, key });
    }
  }
  const t = a => (typeof a.at === 'number' ? a.at : Number.MAX_SAFE_INTEGER);
  return list.sort((x, y) => t(x) - t(y) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

/** データベースに置かれた操作を game.js の action に直す（中身の検証もする） */
export function toGameAction(a) {
  if (!ACTION_TYPES.includes(a?.type)) return { error: '不明な操作です' };
  if (a.type === 'play' || a.type === 'give') {
    const raw = a.cardIds;
    const ids = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
    if (!ids.every(x => typeof x === 'string')) return { error: '不明なカードです' };
    return { action: { type: a.type, pid: a.uid, cardIds: ids } };
  }
  if (a.type === 'pass') return { action: { type: 'pass', pid: a.uid } };
  if (!Number.isInteger(a.playId)) return { error: 'チャレンジの対象がわかりません' };
  return { action: { type: 'challenge', pid: a.uid, playId: a.playId } };
}

/** members の中身を席順の配列にする */
export function memberList(members) {
  return Object.entries(members || {})
    .filter(([, m]) => m && typeof m === 'object' && typeof m.name === 'string')
    .map(([id, m]) => ({
      id, name: m.name, seat: seatNo(m.seat), connected: m.connected !== false,
      ...(typeof m.disconnectedAt === 'number' ? { disconnectedAt: m.disconnectedAt } : {}),
    }))
    .sort((a, b) => a.seat - b.seat);
}

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/**
 * @param {object} opt
 * @param {object|Promise<object>} opt.backend  firebase-backend.js（またはテスト用の偽実装）
 * @param {Storage} [opt.storage]  ルームコードの保存先（既定は localStorage）
 * @param {() => number} [opt.random]  ルームコードを決める乱数
 * @param {() => number} [opt.slotRandom]  枠を試す順番を決める乱数
 * @param {() => number} [opt.rng]  シャッフルの乱数（createGame に渡す）
 * @param {number} [opt.actionTimeoutMs]  ホストの応答を待つ時間
 * @param {() => number} [opt.now]  いまの時刻（ms）。ホスト不在の判定に使う（既定は Date.now。サーバとのずれは自動で足す）
 */
export function createNet({ backend, storage = defaultStorage(), random = Math.random, slotRandom = Math.random, rng = Math.random, actionTimeoutMs = 10000, now = Date.now } = {}) {
  let fb = null;
  let me = null;
  let code = null;
  let meta = null;
  let members = null;
  let pub = null;
  let handIds = null;
  let handEx = null;            // カード交換の場面で、自分がもらった・渡したカード { got, gave }
  let roomUnsubs = [];
  let connUnsub = null;
  let offsetUnsub = null;
  let serverOffset = 0;          // サーバ時刻とこの端末の時計のずれ（ms）。.info/serverTimeOffset
  let closingMessage = null;     // 自分でルームを削除しているとき、meta が消えたあとに出すお知らせ
  let host = null;              // ホスト端末だけ：進行役の状態
  const pending = new Map();    // 送った操作の返事待ち key → { resolve, timer }
  const listeners = new Set();
  const conn = { ready: false, online: false, error: null, message: null, kind: '', seq: 0 };

  const ok = (extra = {}) => ({ ok: true, ...extra });
  const ng = error => ({ ok: false, error });
  const base = c => `rooms/${c}`;

  function say(message, kind = '') {
    conn.message = message;
    conn.kind = kind;
    conn.seq += 1;
  }

  function view() {
    const room = code && meta ? {
      code,
      hostId: meta.hostUid,
      settings: normalizeSettings(meta.settings),
      status: meta.status,
      gameNo: meta.gameNo ?? 0,
      members: memberList(members),
    } : null;
    // pub が届くのが meta より遅れても、前のゲームの pub は見せない
    const showGame = !!room && room.status !== 'waiting' && !!pub && (pub.gameNo ?? room.gameNo) === room.gameNo;
    return {
      room,
      me,
      pub: showGame ? pub : null,
      // 手札は形の正しいカードIDだけを使う（ホストが細工した値で画面が止まらないように）
      hand: showGame && Array.isArray(handIds)
        ? handOf({ hands: { [me]: handIds.filter(id => safeCard(id)) }, revolution: !!pub.revolution }, me) : [],
      exchange: showGame && pub.phase === 'exchange' && handEx ? { got: handEx.got.slice(), gave: handEx.gave.slice() } : null,
      conn: { ...conn },
    };
  }
  const emit = () => { const v = view(); listeners.forEach(cb => cb(v)); };

  // ---- 接続の準備（匿名ログイン → 保存したルームに戻る） ----
  const ready = Promise.resolve(backend).then(async b => {
    if (!b) throw new Error('Firebase の設定がありません');
    fb = b;
    me = b.uid;
    conn.ready = true;
    offsetUnsub = fb.onValue('.info/serverTimeOffset', v => { serverOffset = Number(v) || 0; }, () => {});
    connUnsub = fb.onConnected(c => {
      conn.online = !!c;
      if (c && code && members?.[me]) markConnected(code);
      emit();
    });
    await restore();
    emit();
  }).catch(e => {
    conn.error = errText(e);
    say(`オンラインに接続できません（${conn.error}）`, 'error');
    emit();
  });

  async function whenReady() {
    await ready;
    return fb ? null : ng(`オンラインに接続できません（${conn.error ?? '不明なエラー'}）`);
  }

  async function restore() {
    const c = storage?.getItem(ROOM_STORAGE_KEY);
    if (!c || !CODE_RE.test(c)) return;
    try {
      const [m, mine] = await Promise.all([fb.get(`${base(c)}/meta`), fb.get(`${base(c)}/members/${me}`)]);
      if (!m || !mine) { storage?.removeItem(ROOM_STORAGE_KEY); return; }
      attach(c);
      say('ルームに戻りました');
    } catch {
      storage?.removeItem(ROOM_STORAGE_KEY);
    }
  }

  function onListenError(e) {
    say(`通信エラー（${errText(e)}）`, 'error');
    emit();
  }

  async function markConnected(c) {
    const p = `${base(c)}/members/${me}`;
    try {
      // 切れたらサーバが connected:false と disconnectedAt（切れた時刻）を書く。つながっている間は disconnectedAt を消す
      await fb.onDisconnectSet(`${p}/connected`, false);
      await fb.onDisconnectSet(`${p}/disconnectedAt`, fb.serverTimestamp());
      await fb.update(p, { connected: true, disconnectedAt: null });
    } catch (e) { onListenError(e); }
  }

  /** サーバ時刻でのいま（ms） */
  const serverNow = () => now() + serverOffset;

  /**
   * ホスト不在の状態（ホスト以外の端末だけ意味がある）
   * gone：ホストの接続が切れている／since：切れた時刻（不明なら null）／canDelete：60秒たって、ルームを削除できる
   */
  function hostStatus() {
    const none = { gone: false, since: null, canDelete: false };
    if (!code || !meta || meta.hostUid === me) return none;
    const h = members?.[meta.hostUid];
    if (!h || h.connected !== false) return none;
    const since = typeof h.disconnectedAt === 'number' ? h.disconnectedAt : null;
    return { gone: true, since, canDelete: since !== null && serverNow() - since >= HOST_ABSENT_MS };
  }

  // ---- ルームの購読 ----
  function attach(c) {
    detach();
    code = c;
    storage?.setItem(ROOM_STORAGE_KEY, c);
    const b = base(c);
    roomUnsubs.push(fb.onValue(`${b}/meta`, v => {
      if (code !== c) return;
      if (v == null) { closeRoom(closingMessage ?? ROOM_CLOSED_MESSAGE); return; }
      meta = v;
      if (v.hostUid === me && !host) startHost(c);
      emit();
    }, onListenError));
    roomUnsubs.push(fb.onValue(`${b}/members`, v => {
      if (code !== c) return;
      members = v || {};
      emit();
    }, onListenError));
    roomUnsubs.push(fb.onValue(`${b}/pub`, v => {
      if (code !== c) return;
      pub = parseJson(v);
      emit();
    }, onListenError));
    // 自分の手札だけを購読する（他人の hands/{uid} は一度も読まない）
    roomUnsubs.push(fb.onValue(`${b}/hands/${me}`, v => {
      if (code !== c) return;
      const h = parseHand(v);
      handIds = h.ids;
      handEx = h.exchange;
      emit();
    }, onListenError));
    roomUnsubs.push(fb.onValue(`${b}/results/${me}`, v => {
      if (code !== c) return;
      onResults(c, v);
    }, onListenError));
    markConnected(c);
  }

  function detach() {
    roomUnsubs.forEach(u => u());
    roomUnsubs = [];
    stopHost();
    for (const [, p] of pending) { clearTimeout(p.timer); p.resolve(ng('ルームから出ました')); }
    pending.clear();
    code = null; meta = null; members = null; pub = null; handIds = null; handEx = null;
    closingMessage = null;
  }

  function closeRoom(message) {
    detach();
    storage?.removeItem(ROOM_STORAGE_KEY);
    say(message);
    emit();
  }

  function onResults(c, v) {
    for (const [key, r] of Object.entries(v || {})) {
      const p = pending.get(key);
      if (p) {
        pending.delete(key);
        clearTimeout(p.timer);
        p.resolve(r && r.ok ? ok() : ng(r?.error || '操作できませんでした'));
      }
      fb.remove(`${base(c)}/results/${me}/${key}`).catch(() => {});
    }
  }

  // ---- ホスト端末の進行役 ----
  // actions をサーバ時刻順に applyAction へ渡し、hostState・pub・hands・results をまとめて書く。
  function startHost(c) {
    const h = {
      code: c, game: null, gameNo: Number(meta?.gameNo) || 0, lastHands: {}, done: new Set(),
      latest: undefined, consumed: undefined, unsub: null, chain: null, stopped: false,
    };
    host = h;
    h.chain = fb.get(`${base(c)}/hostState`).then(s => {
      if (h.stopped) return;
      h.game = parseJson(s);
      h.unsub = fb.onValue(`${base(c)}/actions`, v => {
        h.latest = v ?? null;
        schedule(h, () => drain(h));
      }, onListenError);
    }).catch(onListenError);
  }

  function stopHost() {
    if (!host) return;
    host.stopped = true;
    host.unsub?.();
    host = null;
  }

  /** ホストの処理を1本の列に並べる（同時に hostState を書かないため） */
  function schedule(h, fn) {
    const p = h.chain.then(() => (h.stopped ? undefined : fn()));
    h.chain = p.catch(e => onListenError(e));
    return p;
  }

  async function drain(h) {
    while (!h.stopped && h.latest !== h.consumed) {
      const v = h.latest;
      h.consumed = v;
      await processActions(h, v);
    }
  }

  async function processActions(h, val) {
    const all = orderActions(val);
    const present = new Set(all.map(a => `${a.uid}/${a.key}`));
    for (const k of h.done) if (!present.has(k)) h.done.delete(k);
    const list = all.filter(a => !h.done.has(`${a.uid}/${a.key}`));
    if (!list.length) return;
    const upd = {};
    let g = h.game;
    for (const a of list) {
      let err = null;
      if (!g) err = 'ゲームが始まっていません';
      else {
        const t = toGameAction(a);
        if (t.error) err = t.error;
        else {
          const r = applyAction(g, t.action);
          if (r.error) err = r.error; else g = r.state;
        }
      }
      upd[`actions/${a.uid}/${a.key}`] = null;
      upd[`results/${a.uid}/${a.key}`] = err ? { ok: false, error: err } : { ok: true };
      h.done.add(`${a.uid}/${a.key}`);
    }
    if (g !== h.game) {
      h.game = g;
      Object.assign(upd, stateWrites(h, g));
    }
    await fb.update(base(h.code), upd);
  }

  function stateWrites(h, g) {
    const upd = { hostState: JSON.stringify(g), pub: pubJson(g, h.gameNo) };
    for (const p of g.seats) {
      const j = handJson(g, p.id);
      if (h.lastHands[p.id] !== j) { upd[`hands/${p.id}`] = j; h.lastHands[p.id] = j; }
    }
    if (g.phase === 'finished' && meta?.status !== 'finished') upd['meta/status'] = 'finished';
    return upd;
  }

  /**
   * 新しいゲームを配る。rematch（結果画面の「もう一度」）で、前のゲームが終わっていて同じメンバーなら、
   * カード交換の場面から始める（下位の人の強いカードは、ここで上位の人の手札へ移す）
   */
  async function newGame(h, { rematch = false } = {}) {
    const [ms, m] = await Promise.all([fb.get(`${base(h.code)}/members`), fb.get(`${base(h.code)}/meta`)]);
    if (!m) return ng('ルームがありません');
    const players = memberList(ms).map(p => ({ id: p.id, name: p.name }));
    if (players.length < 2) return ng('2人以上で開始できます');
    const prev = rematch && h.game?.phase === 'finished' ? h.game : null;
    const g = createGame({ settings: normalizeSettings(m.settings), players, rng, prev });
    const hands = {};
    h.lastHands = {};
    for (const p of players) { hands[p.id] = handJson(g, p.id); h.lastHands[p.id] = hands[p.id]; }
    h.game = g;
    h.gameNo = (Number(m.gameNo) || 0) + 1;
    h.done.clear();
    await fb.update(base(h.code), {
      'meta/status': 'playing',
      'meta/gameNo': h.gameNo,
      hostState: JSON.stringify(g),
      pub: pubJson(g, h.gameNo),
      hands,
      actions: null,   // 前のゲームに向けた操作は捨てる（出しIDが新しいゲームと重ならないように）
    });
    return ok();
  }

  /** ゲームを打ち切って待機室に戻す。ルーム・席・members は残し、進行中のデータは消す */
  async function stopGame(h) {
    h.game = null;
    h.lastHands = {};
    h.done.clear();
    await fb.update(base(h.code), {
      'meta/status': 'waiting',
      pub: null,          // 前のゲームの公開カードなどを次のゲームに持ち越さない
      hands: null,
      hostState: null,
      actions: null,      // 届いていた操作も捨てる（あとで来た操作は「ゲームが始まっていません」になる）
    });
    return ok();
  }

  // ---- 操作を送る（ホスト端末も同じ道を通る） ----
  async function send(type, extra = {}) {
    const e = await whenReady(); if (e) return e;
    if (!code || !meta) return ng('ルームに入っていません');
    if (meta.status === 'waiting' || !pub) return ng('ゲームが始まっていません');
    if (meta.hostUid !== me && members?.[meta.hostUid]?.connected === false) {
      return ng('ホストが再接続中です。少し待ってください');
    }
    const c = code;
    const path = `${base(c)}/actions/${me}`;
    const key = fb.pushKey(path);
    const result = new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!pending.has(key)) return;
        pending.delete(key);
        fb.remove(`${path}/${key}`).catch(() => {});
        resolve(ng('ホストから応答がありません。もう一度試してください'));
      }, actionTimeoutMs);
      pending.set(key, { resolve, timer });
    });
    fb.set(`${path}/${key}`, { type, ...extra, at: fb.serverTimestamp() }).catch(err => {
      const p = pending.get(key);
      if (!p) return;
      pending.delete(key);
      clearTimeout(p.timer);
      p.resolve(ng(`送れませんでした（${errText(err)}）`));
    });
    return result;
  }

  async function claimSeat(c, i) {
    try {
      const r = await fb.transaction(`${base(c)}/seats/s${i}`, cur => (cur == null || cur === me ? me : undefined));
      return r.committed && r.value === me;
    } catch { return false; }
  }

  const api = {
    kind: NET_KIND,
    ready,

    subscribe(cb) { listeners.add(cb); cb(view()); return () => listeners.delete(cb); },

    async createRoom(settings, name) {
      const e = await whenReady(); if (e) return e;
      const nm = String(name ?? '').trim();
      if (!nm) return ng('ニックネームを入れてください');
      if (nm.length > NAME_MAX) return ng(`ニックネームは${NAME_MAX}文字までです`);
      if (code) await api.leave();
      // ルールで決めた4項目だけを置く（余分なキーはルールで拒否されるため）
      const n = normalizeSettings(settings);
      const st = { maxPlayers: n.maxPlayers, deckSize: n.deckSize, hint: n.hint, revolution: n.revolution };
      const newCode = () => String(1000 + Math.floor(random() * 9000));
      const slotValue = cand => ({ code: cand, hostUid: me, at: fb.serverTimestamp() });

      // 1. 枠（roomSlots/0〜9）をランダムな順に試して1つ確保する。空きか期限切れの枠だけがルールで通る
      const order = Array.from({ length: SLOT_COUNT }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(slotRandom() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      let slot = null, cand = null, oldCode = null;
      for (const i of order) {
        const s = String(i);
        // 期限切れの枠だけは読める（前のルームのコードを知って、あとで消すため）。読めなければ null
        const old = await fb.get(slotPath(s)).catch(() => null);
        cand = newCode();
        try {
          await fb.set(slotPath(s), slotValue(cand));
          slot = s;
          oldCode = old && CODE_RE.test(String(old.code)) ? String(old.code) : null;
          break;
        } catch { /* 使用中の枠 → 次の枠へ */ }
      }
      if (slot === null) return ng(ROOMS_FULL_MESSAGE);
      // 期限切れの枠を引きついだときは、前のルームの残りを消してみる（だめでもよい）
      if (oldCode) await fb.remove(base(oldCode)).catch(() => {});

      // 2. ルームの meta を作る（枠がこのコードを指しているときだけルールで通る）。
      //    コードが既存のルームと重なったら、別のコードで枠を書き直してやり直す
      let c = null;
      for (let i = 0; i < 30 && !c; i++) {
        if (i > 0) {
          cand = newCode();
          try { await fb.set(slotPath(slot), slotValue(cand)); } catch { break; }
        }
        try {
          if (await fb.get(`${base(cand)}/meta`)) continue;
          await fb.set(`${base(cand)}/meta`, { hostUid: me, settings: st, status: 'waiting', createdAt: fb.serverTimestamp(), gameNo: 0, slot });
          c = cand;
        } catch { /* 使えないコード（ルールで拒否）→ 別のコードで */ }
      }
      if (!c) {
        await fb.remove(slotPath(slot)).catch(() => {});
        return ng('ルームを作れませんでした。もう一度試してください');
      }
      try {
        if (!(await claimSeat(c, 0))) throw new Error('席を確保できません');
        await fb.set(`${base(c)}/members/${me}`, { name: nm, seat: 's0', connected: true, joinedAt: fb.serverTimestamp() });
      } catch (err) {
        await fb.remove(base(c)).catch(() => {});
        await fb.remove(slotPath(slot)).catch(() => {});
        return ng(`ルームを作れませんでした（${errText(err)}）`);
      }
      attach(c);
      emit();
      return ok({ code: c, myId: me });
    },

    async joinRoom(codeIn, name) {
      const e = await whenReady(); if (e) return e;
      const c = String(codeIn ?? '').trim();
      const nm = String(name ?? '').trim();
      if (!nm) return ng('ニックネームを入れてください');
      if (nm.length > NAME_MAX) return ng(`ニックネームは${NAME_MAX}文字までです`);
      if (!CODE_RE.test(c)) return ng('そのルームは見つかりません');
      let m, mine;
      try {
        [m, mine] = await Promise.all([fb.get(`${base(c)}/meta`), fb.get(`${base(c)}/members/${me}`)]);
      } catch (err) { return ng(`通信エラー（${errText(err)}）`); }
      if (!m) return ng('そのルームは見つかりません');
      if (mine) {
        // 前に入っていたルーム：同じ席に戻る
        if (code !== c) attach(c);
        emit();
        return ok({ myId: me, rejoined: true });
      }
      if (m.status !== 'waiting') return ng('ゲームが始まっています');
      const max = normalizeSettings(m.settings).maxPlayers;
      const ms = (await fb.get(`${base(c)}/members`)) || {};
      const list = memberList(ms);
      if (list.length >= max) return ng('満員です');
      if (list.some(p => p.name === nm)) return ng('同じニックネームの人がいます');
      let seat = null;
      for (let i = 0; i < max && seat === null; i++) if (await claimSeat(c, i)) seat = `s${i}`;
      if (seat === null) return ng('満員です');
      try {
        await fb.set(`${base(c)}/members/${me}`, { name: nm, seat, connected: true, joinedAt: fb.serverTimestamp() });
      } catch (err) {
        await fb.remove(`${base(c)}/seats/${seat}`).catch(() => {});
        return ng(`入室できませんでした（${errText(err)}）`);
      }
      if (code && code !== c) await api.leave();
      attach(c);
      emit();
      return ok({ myId: me });
    },

    async leave() {
      const e = await whenReady(); if (e) return e;
      if (!code) { emit(); return ok(); }
      const c = code;
      const isHost = meta?.hostUid === me;
      const status = meta?.status;
      const slot = meta?.slot;
      const seat = members?.[me]?.seat;
      detach();   // 進行役のループもここで止まる
      storage?.removeItem(ROOM_STORAGE_KEY);
      emit();
      const b = base(c);
      try {
        await fb.onDisconnectCancel(`${b}/members/${me}/connected`);
        await fb.onDisconnectCancel(`${b}/members/${me}/disconnectedAt`);
        if (isHost) {
          // ホストが出たらルームを削除し、枠も空ける（ホスト交代はしない）。
          // ほかの端末は meta が消えたのを見て「ホストがルームを閉じました」と出す
          await fb.remove(b);
          if (typeof slot === 'string' && /^[0-9]$/.test(slot)) {
            // 枠がもう別のルームに使われていれば（期限切れで再利用）、ルールで拒否される。それでよい
            await fb.remove(slotPath(slot)).catch(() => {});
          }
        } else if (status === 'waiting') {
          await fb.update(b, { [`members/${me}`]: null, ...(seat ? { [`seats/${seat}`]: null } : {}) });
        } else if (status === 'finished') {
          // 結果画面での退室：その人だけ抜ける（「もう一度」の参加者に入らない）。ルームは残す
          await fb.remove(`${b}/members/${me}`);
        } else {
          // ゲーム中は席を残す（同じコードで入り直せば戻れる）
          await fb.set(`${b}/members/${me}/connected`, false);
        }
      } catch (err) {
        return ng(`退室の記録に失敗しました（${errText(err)}）`);
      }
      return ok();
    },

    async startGame() {
      const e = await whenReady(); if (e) return e;
      if (!code || !meta) return ng('ルームがありません');
      if (meta.hostUid !== me || !host) return ng('開始できるのはホストだけです');
      const h = host;
      return schedule(h, () => newGame(h)).catch(err => ng(`開始できませんでした（${errText(err)}）`));
    },

    async rematch() {
      const e = await whenReady(); if (e) return e;
      if (!code || !meta) return ng('ルームがありません');
      if (meta.hostUid !== me || !host) return ng('「もう一度」はホストが始めます。少し待ってください');
      const h = host;
      return schedule(h, () => newGame(h, { rematch: true })).catch(err => ng(`開始できませんでした（${errText(err)}）`));
    },

    /** （ホストだけ）ゲームを途中で打ち切り、全員を待機室に戻す。ルームは残る */
    async endGame() {
      const e = await whenReady(); if (e) return e;
      if (!code || !meta) return ng('ルームがありません');
      if (meta.hostUid !== me || !host) return ng('ゲームを終了できるのはホストだけです');
      if (meta.status !== 'playing') return ng('ゲーム中ではありません');
      const h = host;
      return schedule(h, () => stopGame(h)).catch(err => ng(`ゲームを終了できませんでした（${errText(err)}）`));
    },

    /** ホスト不在の状態（{ gone, since, canDelete }）。画面が定期的に呼ぶ */
    hostStatus,

    /** （ホスト以外）ホストが60秒以上いないルームを削除して、自分はトップに戻る */
    async closeAbandoned() {
      const e = await whenReady(); if (e) return e;
      if (!code || !meta) return ng('ルームがありません');
      const st = hostStatus();
      if (!st.gone) return ng('ホストはつながっています');
      if (!st.canDelete) return ng('ホストが戻るのを、もう少し待ってください');
      const c = code;
      const slot = meta.slot;
      closingMessage = ROOM_DELETED_MESSAGE;
      try {
        await fb.onDisconnectCancel(`${base(c)}/members/${me}/connected`).catch(() => {});
        await fb.onDisconnectCancel(`${base(c)}/members/${me}/disconnectedAt`).catch(() => {});
        await fb.remove(base(c));
      } catch (err) {
        closingMessage = null;
        if (code === c) markConnected(c);   // 消せなかったので、切断時の予約をやり直す
        return ng(`ルームを削除できませんでした（${errText(err)}）`);
      }
      // 枠はホストしか消せないので、拒否されてもよい（枠は4時間で期限切れになる）
      if (typeof slot === 'string' && /^[0-9]$/.test(slot)) await fb.remove(slotPath(slot)).catch(() => {});
      if (code === c) closeRoom(ROOM_DELETED_MESSAGE);
      return ok();
    },

    async play(cardIds) { return send('play', { cardIds: Array.isArray(cardIds) ? cardIds.slice() : [] }); },
    async pass() { return send('pass'); },
    async challenge(playId) { return send('challenge', { playId }); },
    /** カード交換：選んだカードを渡す（自分が上位の組のときだけ、ホストが受け付ける） */
    async give(cardIds) { return send('give', { cardIds: Array.isArray(cardIds) ? cardIds.slice() : [] }); },

    /** 購読をすべて止める（テストと、ページを離れるとき用。ルームの席はそのまま） */
    dispose() {
      roomUnsubs.forEach(u => u());
      roomUnsubs = [];
      stopHost();
      for (const [, p] of pending) { clearTimeout(p.timer); p.resolve(ng('終了しました')); }
      pending.clear();
      connUnsub?.();
      offsetUnsub?.();
      listeners.clear();
    },
  };

  return api;
}
