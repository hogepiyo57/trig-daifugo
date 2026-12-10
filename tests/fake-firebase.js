// テスト用：Firebase Realtime Database のメモリ上の偽実装
// js/firebase-backend.js と同じ関数をそろえる。ネットワークには出ない。
// - 値は木構造で持ち、null と空のオブジェクトは消える（RTDB と同じ）。
// - serverTimestamp() は書き込んだ瞬間の server.clock に置きかわる（書くたびに clock が 1 進む）。
// - onValue は非同期に呼ばれ、値が変わったときだけ呼ばれる。
// - client.pause() でその端末への通知を止め、resume() でまとめて届ける（同時操作の再現用）。
// - client.goOffline() で onDisconnect の予約を実行し、.info/connected を false にする。
// - client.readLog に、その端末が読んだ／購読したパスを記録する（他人の手札を読まないことの確認用）。
// 権限（ルール）は、ルームの枠（roomSlots）とルームの作成・削除（ホスト不在の60秒後の削除を含む）にかかわる部分だけをまねる（checkWrite / checkRead）。
// それ以外のルールは判定しない。ルール全体の確認は Firebase 側（tests/rest-rules-check.mjs など）で行う。

const isSv = v => v && typeof v === 'object' && v['.sv'] === 'timestamp';
const segs = p => String(p).split('/').filter(Boolean);
const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/** 枠の期限（database.rules.json の 14400000 = 4時間） */
export const SLOT_TTL_MS = 4 * 60 * 60 * 1000;
/** ホスト不在でルームを削除できるまでの時間（database.rules.json の 60000 = 60秒） */
export const HOST_ABSENT_MS = 60 * 1000;
const CODE_RE = /^[1-9]\d{3}$/;

function denied(path) {
  const e = new Error(`PERMISSION_DENIED: ${path}`);
  e.code = 'PERMISSION_DENIED';
  return e;
}

function norm(v, ts) {
  if (v === undefined || v === null) return null;
  if (isSv(v)) return ts;
  if (typeof v === 'object') {
    const out = {};
    let n = 0;
    for (const [k, x] of Object.entries(v)) {
      const y = norm(x, ts);
      if (y !== null) { out[k] = y; n++; }
    }
    if (n === 0) return null;
    const keys = Object.keys(out);
    if (keys.every((k, i) => k === String(i))) return keys.map(k => out[k]);
    return out;
  }
  return v;
}

export function createFakeServer({ rules = true } = {}) {
  const server = {
    rules,
    root: {},
    clock: 1000,
    keySeq: 0,
    listeners: new Set(),
    connLis: new Set(),
    clients: [],
    queue: new Set(),
    scheduled: false,
  };

  function readAt(path) {
    let node = server.root;
    for (const s of segs(path)) {
      if (node == null || typeof node !== 'object') return null;
      node = node[s];
    }
    return clone(node ?? null);
  }

  function writeAt(path, value) {
    const ss = segs(path);
    if (!ss.length) { server.root = value ?? {}; return; }
    let node = server.root;
    const stack = [];
    for (const s of ss.slice(0, -1)) {
      if (node[s] == null || typeof node[s] !== 'object') {
        if (value === null) return;
        node[s] = {};
      }
      stack.push([node, s]);
      node = node[s];
    }
    const last = ss[ss.length - 1];
    if (value === null) delete node[last]; else node[last] = value;
    for (let i = stack.length - 1; i >= 0; i--) {
      const [parent, k] = stack[i];
      if (Object.keys(parent[k]).length === 0) delete parent[k]; else break;
    }
  }

  function apply(pairs) {
    const ts = server.clock++;
    for (const [p, v] of pairs) writeAt(p, norm(v, ts));
    for (const l of server.listeners) enqueue(l);
  }

  // ---- ルールのまね（枠とルームの作成・削除だけ） ----
  const expired = (slot, ts) => !!slot && typeof slot.at === 'number' && slot.at < ts - SLOT_TTL_MS;

  /** 1つの書き込み（path に value）が、uid に許されるか。許されなければ例外 */
  function checkWrite(uid, path, value, ts) {
    const ss = segs(path);
    if (ss[0] === 'roomSlots') {
      // roomSlots/{0〜9} を丸ごと書く・消すだけ
      if (ss.length !== 2 || !/^[0-9]$/.test(ss[1])) throw denied(path);
      const cur = readAt(path);
      if (value == null) {
        if (!cur || cur.hostUid !== uid) throw denied(path);
        return;
      }
      if (cur && !expired(cur, ts) && cur.hostUid !== uid) throw denied(path);
      const v = norm(value, ts);
      const keys = Object.keys(v || {}).sort().join(',');
      if (keys !== 'at,code,hostUid' || v.hostUid !== uid || v.at !== ts || typeof v.code !== 'string' || !CODE_RE.test(v.code)) throw denied(path);
      return;
    }
    if (ss[0] !== 'rooms' || ss.length < 2) return;
    const code = ss[1];
    const room = readAt(`rooms/${code}`);
    const isHost = room?.meta?.hostUid === uid;
    if (ss.length === 2) {
      if (isHost) return;
      // ホスト以外は「削除だけ」で、次のどちらかのときだけ
      //  ・枠がもう別のルームを指している
      //  ・書く人がメンバーで、ホストが connected:false かつ disconnectedAt から60秒以上たっている
      const slot = room?.meta?.slot;
      if (value == null && typeof slot === 'string' && readAt(`roomSlots/${slot}/code`) !== code) return;
      const hm = room?.members?.[room?.meta?.hostUid];
      if (value == null && room?.members?.[uid] && hm && hm.connected === false
        && typeof hm.disconnectedAt === 'number' && ts - hm.disconnectedAt >= HOST_ABSENT_MS) return;
      throw denied(path);
    }
    if (ss[2] === 'meta' && !isHost) {
      // meta の作成：ルームがまだ無く、自分の枠がこのコードを指しているときだけ
      if (ss.length !== 3 || room != null || value == null) throw denied(path);
      const v = norm(value, ts);
      const slot = v?.slot;
      if (v?.hostUid !== uid || typeof slot !== 'string' || !/^[0-9]$/.test(slot) || v.createdAt !== ts) throw denied(path);
      const s = readAt(`roomSlots/${slot}`);
      if (s?.code !== code || s?.hostUid !== uid) throw denied(path);
    }
  }

  /** 読み取り：roomSlots は期限切れの枠だけ読める（ほかはまねない） */
  function checkRead(path, ts) {
    const ss = segs(path);
    if (ss[0] !== 'roomSlots') return;
    if (ss.length < 2 || !expired(readAt(`roomSlots/${ss[1]}`), ts)) throw denied(path);
  }

  /** uid の書き込み（複数の場所をまとめて）。1つでも拒否されたら何も書かない */
  function commit(uid, pairs) {
    if (server.rules) for (const [p, v] of pairs) checkWrite(uid, p, v, server.clock);
    apply(pairs);
  }

  function enqueue(l) {
    server.queue.add(l);
    if (!server.scheduled) {
      server.scheduled = true;
      setImmediate(flushQueue);
    }
  }

  function flushQueue() {
    server.scheduled = false;
    const items = [...server.queue];
    server.queue.clear();
    for (const l of items) {
      if (!server.listeners.has(l) && !server.connLis.has(l)) continue;
      if (l.client.paused) { l.client.held.add(l); continue; }
      l.deliver();
    }
  }

  server.read = readAt;
  /** テスト用：サーバの時計を ms 進める */
  server.advance = ms => { server.clock += ms; };
  /** テストからデータを直接置く */
  server.put = (path, value) => apply([[path, value]]);

  /** uid の端末をつなぐ（同じ uid で何度でもつなげる＝リロード） */
  server.connect = uid => {
    const client = { uid, online: true, paused: false, held: new Set(), onDisc: new Map(), readLog: [] };
    server.clients.push(client);
    const log = (kind, path) => client.readLog.push({ kind, path: segs(path).join('/') });

    client.pause = () => { client.paused = true; };
    client.resume = () => {
      client.paused = false;
      const items = [...client.held];
      client.held.clear();
      items.forEach(enqueue);
    };
    client.goOffline = () => {
      client.online = false;
      const ops = [...client.onDisc.entries()];
      client.onDisc.clear();
      if (ops.length) apply(ops);
      for (const l of server.connLis) if (l.client === client) enqueue(l);
    };
    client.goOnline = () => {
      client.online = true;
      for (const l of server.connLis) if (l.client === client) enqueue(l);
    };

    client.backend = {
      uid,
      async get(p) { log('get', p); if (server.rules) checkRead(p, server.clock); return readAt(p); },
      async set(p, v) { commit(uid, [[p, v]]); },
      async update(p, obj) { commit(uid, Object.entries(obj).map(([k, v]) => [`${p}/${k}`, v])); },
      async remove(p) { commit(uid, [[p, null]]); },
      pushKey() { server.keySeq += 1; return `k${String(server.clock).padStart(10, '0')}-${String(server.keySeq).padStart(6, '0')}`; },
      async transaction(p, fn) {
        log('transaction', p);
        const cur = readAt(p);
        const next = fn(cur);
        if (next === undefined) return { committed: false, value: cur };
        commit(uid, [[p, next]]);
        return { committed: true, value: readAt(p) };
      },
      onValue(p, cb) {
        log('onValue', p);
        const l = { client, last: undefined };
        l.deliver = () => {
          const v = readAt(p);
          const j = JSON.stringify(v);
          if (j === l.last) return;
          l.last = j;
          cb(v);
        };
        server.listeners.add(l);
        enqueue(l);
        return () => server.listeners.delete(l);
      },
      async onDisconnectSet(p, v) { client.onDisc.set(segs(p).join('/'), v); },
      async onDisconnectCancel(p) { client.onDisc.delete(segs(p).join('/')); },
      onConnected(cb) {
        const l = { client, last: undefined };
        l.deliver = () => {
          if (l.last === client.online) return;
          l.last = client.online;
          cb(client.online);
        };
        server.connLis.add(l);
        enqueue(l);
        return () => server.connLis.delete(l);
      },
      serverTimestamp: () => ({ '.sv': 'timestamp' }),
    };
    return client;
  };

  /** 通知と非同期の処理が落ち着くまで待つ */
  server.settle = async () => {
    let idle = 0;
    for (let i = 0; i < 2000 && idle < 8; i++) {
      await new Promise(r => setImmediate(r));
      if (server.queue.size === 0 && !server.scheduled) idle++; else idle = 0;
    }
  };

  return server;
}

/** localStorage の代わり */
export function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
  };
}
