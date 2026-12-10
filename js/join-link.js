// 三角比大富豪 — 参加リンク（QR コードの中身）の組み立てと読み取り（DOM を使わない純粋関数）
// リンクの形： <このアプリのアドレス>?room=<4桁のルームコード>

/** ルームコードの形（4桁・1〜9で始まる。net.js が作るコードは 1000〜9999） */
export const ROOM_CODE_RE = /^[1-9][0-9]{3}$/;

/** 正しい形のルームコードか */
export const isRoomCode = s => typeof s === 'string' && ROOM_CODE_RE.test(s);

/**
 * 参加リンクを作る。作れないとき（コードが不正・アドレスが http(s) でない）は null。
 * @param {string} baseUrl  このアプリのアドレス（location.origin + location.pathname）。
 *                          ?以降・#以降が付いていても捨てる（?demo= などは引き継がない）
 * @param {string} code     ルームコード
 */
export function buildJoinLink(baseUrl, code) {
  if (!isRoomCode(code)) return null;
  try {
    const u = new URL(String(baseUrl));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.search = '';
    u.hash = '';
    u.searchParams.set('room', code);
    return u.href;
  } catch {
    return null;
  }
}

/**
 * URL の検索部分（location.search）から、正しい形のルームコードを取り出す。
 * 無い・不正な形・複数回の指定（どれを使うか決められない）のときは null。
 * @param {string} search  例 '?room=4827&x=1'
 */
export function readRoomParam(search) {
  try {
    const all = new URLSearchParams(String(search ?? '')).getAll('room');
    return all.length === 1 && isRoomCode(all[0]) ? all[0] : null;
  } catch {
    return null;
  }
}
