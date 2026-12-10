// 三角比大富豪 — Firebase の設定（雛形）
//
// 使い方
//   1. このファイルをコピーして、同じフォルダに firebase-config.js という名前で保存する。
//   2. Firebase コンソール → プロジェクトの設定 → マイアプリ → ウェブアプリ に出ている
//      firebaseConfig の値を、下の '' の中に貼る（databaseURL も忘れずに）。
//   3. ページを開き直す。画面の隅の「ローカルモード」が消えれば、オンライン対戦になっている。
//
// firebase-config.js が無いとき、または apiKey・databaseURL・projectId が空のときは、
// 自動で通信なしのローカルモード（local-net.js）で動く。
//
// メモ：ウェブ用の apiKey は秘密の鍵ではない（ブラウザに配られる値）。
// データを守るのは database.rules.json のルール。
export const firebaseConfig = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',      // 例 https://xxxx-default-rtdb.asia-southeast1.firebasedatabase.app
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};
