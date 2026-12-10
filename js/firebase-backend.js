// 三角比大富豪 — Firebase SDK の薄いラッパー
// net.js は Firebase を直接さわらず、ここで作る backend を通して読み書きする。
// テストでは tests/fake-firebase.js の偽実装に差し替える（同じ関数をそろえてある）。
//
// backend の関数（path は 'rooms/1234/meta' のような文字列）
//   uid                       匿名ログインの uid（席の識別に使う）
//   get(path)                 → Promise<値|null>
//   set(path, value)          → Promise
//   update(path, {相対パス: 値})  → Promise（複数の場所をまとめて書く）
//   remove(path)              → Promise
//   pushKey(path)             → 新しいキー（時刻順に並ぶ。書き込みはしない）
//   transaction(path, fn)     → Promise<{ committed, value }>（fn が undefined を返すと中止）
//   onValue(path, cb, onErr)  → 購読をやめる関数
//   onDisconnectSet(path, v)  → Promise（切断したらサーバが v を書く）
//   onDisconnectCancel(path)  → Promise
//   onConnected(cb)           → 購読をやめる関数（cb(true/false)）
//   serverTimestamp()         → サーバ時刻のしるし
export const FIREBASE_SDK_VERSION = '12.5.0';
const CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

/** firebaseConfig が使える値か（空の雛形のままなら false） */
export function isUsableConfig(c) {
  return !!(c && typeof c === 'object' && c.apiKey && c.databaseURL && c.projectId);
}

/** Firebase に接続し、匿名ログインしてから backend を返す */
export async function createFirebaseBackend(config) {
  const [appMod, authMod, dbMod] = await Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-auth.js`),
    import(`${CDN}/firebase-database.js`),
  ]);
  const app = appMod.initializeApp(config);
  const auth = authMod.getAuth(app);
  // 前に匿名ログインした uid はブラウザに保存されている。あればそれを使う（リロードで同じ席に戻るため）
  await auth.authStateReady();
  if (!auth.currentUser) await authMod.signInAnonymously(auth);
  const uid = auth.currentUser.uid;
  const db = dbMod.getDatabase(app);
  const r = p => dbMod.ref(db, p);

  return {
    uid,
    async get(p) { return (await dbMod.get(r(p))).val(); },
    set: (p, v) => dbMod.set(r(p), v),
    update: (p, v) => dbMod.update(r(p), v),
    remove: p => dbMod.remove(r(p)),
    pushKey: p => dbMod.push(r(p)).key,
    async transaction(p, fn) {
      const res = await dbMod.runTransaction(r(p), fn);
      return { committed: res.committed, value: res.snapshot.val() };
    },
    onValue: (p, cb, onErr) => dbMod.onValue(r(p), s => cb(s.val()), onErr),
    onDisconnectSet: (p, v) => dbMod.onDisconnect(r(p)).set(v),
    onDisconnectCancel: p => dbMod.onDisconnect(r(p)).cancel(),
    onConnected: cb => dbMod.onValue(r('.info/connected'), s => cb(!!s.val())),
    serverTimestamp: () => dbMod.serverTimestamp(),
  };
}
