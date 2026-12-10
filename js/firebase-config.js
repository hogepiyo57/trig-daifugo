// 三角比大富豪 — Firebase の設定（プロジェクト sankakuhi-daifugo）
//
// メモ：ウェブ用の apiKey は秘密の鍵ではない（ブラウザに配られる値）。
// データを守るのは database.rules.json のルール。公開前に、README の
// 「API キーについて」の手順で、使えるサイトを制限する。
export const firebaseConfig = {
  apiKey: 'AIzaSyB6mmzN9Tq-rR7PcyFSueAkbldciPFIDLM',
  authDomain: 'sankakuhi-daifugo.firebaseapp.com',
  databaseURL: 'https://sankakuhi-daifugo-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'sankakuhi-daifugo',
  storageBucket: 'sankakuhi-daifugo.firebasestorage.app',
  messagingSenderId: '43066576834',
  appId: '1:43066576834:web:2aa8899ae8aa7dd685d05b',
};
