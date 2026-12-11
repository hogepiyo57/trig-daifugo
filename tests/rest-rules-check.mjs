// 三角比大富豪 — 実際の Firebase で database.rules.json が効いているかを確かめるスクリプト
//
// 使い方（このフォルダで）
//   node tests/rest-rules-check.mjs
//
// 前もって必要なこと
//   - README の「オンライン対戦の準備」を終えている（匿名ログインが有効、ルールを公開済み）
//   - js/firebase-config.js に apiKey と databaseURL が入っている
//
// することと後始末
//   - 匿名のテストユーザーを3人作る（A＝ホスト、B＝参加者、C＝ルーム外の人）。ユーザーはそのまま残る
//     （消したいときは Firebase コンソール →Authentication→ユーザー から消す）。
//   - Firebase の REST API で、許可されるはずの操作・拒否されるはずの操作を順に試し、OK／NG を一覧で出す。
//   - 「9 打ち切りとホスト不在」では、ホスト不在 60 秒を確かめるため、途中で 61 秒待つ（全体で 1 分ほど余分にかかる）。
//   - 最後に、作ったルームと枠をすべて消す。
//   - npm test では動かさない（実際の Firebase に書き込むため）。
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const CONFIG_PATH = fileURLToPath(new URL('../js/firebase-config.js', import.meta.url));

function usage(msg) {
  console.log(msg);
  console.log('');
  console.log('使い方: node tests/rest-rules-check.mjs');
  console.log('  js/firebase-config.js（apiKey と databaseURL）が必要です。');
  console.log('  README の「オンライン対戦の準備」を終えてから実行してください。');
  process.exit(1);
}

if (!existsSync(CONFIG_PATH)) usage('js/firebase-config.js がありません。');
let config;
try {
  const m = await import(pathToFileURL(CONFIG_PATH).href);
  config = m.firebaseConfig ?? m.default;
} catch (e) {
  usage(`js/firebase-config.js を読めませんでした（${e.message}）。`);
}
if (!config?.apiKey || !config?.databaseURL) usage('js/firebase-config.js の apiKey または databaseURL が空です。');

const DB = String(config.databaseURL).replace(/\/+$/, '');
const SV = { '.sv': 'timestamp' };

// ---- 通信の小道具 ----
async function signUp() {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(config.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`匿名ログインに失敗しました: ${j?.error?.message ?? r.status}（Authentication で「匿名」が有効か確かめてください）`);
  return { uid: j.localId, token: j.idToken };
}

/** REST で読み書きする。{ ok, status, body } */
async function req(user, method, path, body) {
  const url = `${DB}/${path}.json?auth=${encodeURIComponent(user.token)}`;
  const r = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = null;
  try { j = await r.json(); } catch { /* 空 */ }
  return { ok: r.ok, status: r.status, body: j };
}
const get = (u, p) => req(u, 'GET', p);
const put = (u, p, v) => req(u, 'PUT', p, v);
const patch = (u, p, v) => req(u, 'PATCH', p, v);
const del = (u, p) => req(u, 'DELETE', p);

// ---- 結果の記録 ----
const results = [];
let section = '';
function expect(label, shouldAllow, res) {
  const allowed = res.ok;
  const pass = allowed === shouldAllow;
  results.push({ section, label, expected: shouldAllow ? '許可' : '拒否', actual: allowed ? '許可' : `拒否(${res.status})`, pass });
  console.log(`${pass ? 'OK' : 'NG'}  [${section}] ${label}  期待:${shouldAllow ? '許可' : '拒否'}  結果:${allowed ? '許可' : `拒否(${res.status})`}`);
  return res;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const randCode = () => String(1000 + Math.floor(Math.random() * 9000));

// ---- 本体 ----
const A = await signUp();   // ホスト
const B = await signUp();   // 参加者
const C = await signUp();   // ルーム外の人
console.log(`テストユーザー: A(ホスト)=${A.uid} / B(参加者)=${B.uid} / C(ルーム外)=${C.uid}`);
console.log('');

const cleanup = [];   // [user, path] 後始末で消す場所（逆順に消す）
let slotA = null, code = null, slotC = null;

try {
  // 1. 枠の確保
  section = '1 枠';
  code = randCode();
  for (let n = 0; n < 10 && slotA === null; n++) {
    const r = await put(A, `roomSlots/${n}`, { code, hostUid: A.uid, at: SV });
    if (r.ok) slotA = String(n);
  }
  if (slotA === null) throw new Error('空いている枠がありません（10個とも使用中）。時間をおくか、コンソールで roomSlots を確かめてください');
  cleanup.push([A, `roomSlots/${slotA}`]);
  console.log(`A が枠 ${slotA} を確保（ルームコード ${code}）`);
  expect('確保済みの枠に別の人(B)が書く', false, await put(B, `roomSlots/${slotA}`, { code: randCode(), hostUid: B.uid, at: SV }));
  expect('確保済みの枠を別の人(B)が消す', false, await del(B, `roomSlots/${slotA}`));
  expect('期限内の枠は本人(A)でも読めない', false, await get(A, `roomSlots/${slotA}`));
  expect('枠の一覧は読めない', false, await get(A, 'roomSlots'));
  expect('0〜9 以外の枠（roomSlots/10）', false, await put(C, 'roomSlots/10', { code: randCode(), hostUid: C.uid, at: SV }));

  // 2. ルーム作成
  section = '2 作成';
  const settings = { maxPlayers: 3, deckSize: 27, hint: 'figure', revolution: true };
  const meta = { hostUid: A.uid, settings, status: 'waiting', createdAt: SV, gameNo: 0, slot: slotA };
  expect('meta の作成時刻を過去にする（createdAt=1）', false, await put(A, `rooms/${code}/meta`, { ...meta, createdAt: 1 }));
  expect('枠と違う slot で作る', false, await put(A, `rooms/${code}/meta`, { ...meta, slot: slotA === '9' ? '8' : '9' }));
  // 0切りは廃止。zeroCut は任意の項目として残してある（キャッシュに残った古い版のクライアントが部屋を作れるように）
  expect('zeroCut が真偽値でない（"はい"）', false, await put(A, `rooms/${code}/meta`, { ...meta, settings: { ...settings, zeroCut: 'はい' } }));
  expect('知らない項目（extra）を設定に入れる', false, await put(A, `rooms/${code}/meta`, { ...meta, settings: { ...settings, extra: true } }));
  expect('古い版（zeroCut あり）の設定でも部屋が作れる', true, await put(A, `rooms/${code}/meta`, { ...meta, settings: { ...settings, zeroCut: true } }));
  expect('5人でも27枚の設定で部屋が作れる', true, await put(A, `rooms/${code}/meta`, { ...meta, settings: { ...settings, maxPlayers: 5, deckSize: 27 } }));
  expect('3人で54枚の設定は拒否', false, await put(A, `rooms/${code}/meta`, { ...meta, settings: { ...settings, maxPlayers: 3, deckSize: 54 } }));
  expect('（作り直すため）ホスト(A)が自分の部屋を消す', true, await del(A, `rooms/${code}`));
  expect('ホスト(A)がルームを作る（サーバ時刻・zeroCut なし）', true, await put(A, `rooms/${code}/meta`, meta));
  cleanup.push([A, `rooms/${code}`]);
  expect('既存コードへの上書き（B）', false, await put(B, `rooms/${code}/meta`, { ...meta, hostUid: B.uid }));
  // C が自分の枠を取って、ホストを A と偽って別のルームを作ろうとする
  const code2 = code === '9999' ? '9998' : String(Number(code) + 1);
  for (let n = 0; n < 10 && slotC === null; n++) {
    const r = await put(C, `roomSlots/${n}`, { code: code2, hostUid: C.uid, at: SV });
    if (r.ok) slotC = String(n);
  }
  if (slotC !== null) {
    cleanup.push([C, `roomSlots/${slotC}`]);
    expect('他人(A)をホストと偽って作る（C）', false, await put(C, `rooms/${code2}/meta`, { ...meta, hostUid: A.uid, slot: slotC }));
    expect('他人(A)の枠を使って作る（C）', false, await put(C, `rooms/${code2}/meta`, { ...meta, hostUid: C.uid, slot: slotA }));
    const del2 = await del(C, `roomSlots/${slotC}`);
    expect('自分の枠を消す（C）', true, del2);
    if (del2.ok) cleanup.pop();
  } else {
    console.log('（空き枠がないため、ホスト偽装の確認を飛ばしました）');
  }

  // 3. 参加
  section = '3 参加';
  expect('ホストが席 s0 を取る', true, await put(A, `rooms/${code}/seats/s0`, A.uid));
  expect('ホストの members', true, await put(A, `rooms/${code}/members/${A.uid}`, { name: 'A', seat: 's0', connected: true, joinedAt: SV }));
  expect('B が席 s1 を取る', true, await put(B, `rooms/${code}/seats/s1`, B.uid));
  expect('B の members', true, await put(B, `rooms/${code}/members/${B.uid}`, { name: 'B', seat: 's1', connected: true, joinedAt: SV }));
  expect('取られた席 s1 を C が取る', false, await put(C, `rooms/${code}/seats/s1`, C.uid));
  expect('定員(3人)を超える席 s3 を C が取る', false, await put(C, `rooms/${code}/seats/s3`, C.uid));
  expect('B が他人(C)の members を書く', false, await put(B, `rooms/${code}/members/${C.uid}`, { name: 'C', seat: 's1', connected: true, joinedAt: SV }));

  // 7. meta の1項目だけの更新（最重要：子だけの更新が meta の .validate と衝突しないか）
  section = '7 meta更新';
  expect('ホストが meta/status だけを PATCH で更新', true, await patch(A, `rooms/${code}/meta`, { status: 'playing' }));
  expect('ホストが meta/gameNo だけを PUT で更新', true, await put(A, `rooms/${code}/meta/gameNo`, 1));
  expect('ホストが rooms/{code} への PATCH で meta/status を更新（net.js の書き方）', true, await patch(A, `rooms/${code}`, { 'meta/status': 'playing', 'meta/gameNo': 1 }));
  expect('B が meta/status を書く', false, await put(B, `rooms/${code}/meta/status`, 'finished'));
  expect('ホストでも slot は変えられない', false, await patch(A, `rooms/${code}/meta`, { slot: slotA === '9' ? '8' : '9' }));
  expect('ホストでも hostUid は変えられない', false, await patch(A, `rooms/${code}/meta`, { hostUid: B.uid }));

  section = '3 参加';
  expect('開始後に C が空席 s2 を取る', false, await put(C, `rooms/${code}/seats/s2`, C.uid));
  expect('開始後に C が members に入る', false, await put(C, `rooms/${code}/members/${C.uid}`, { name: 'C', seat: 's2', connected: true, joinedAt: SV }));

  // 4. 手札
  section = '4 手札';
  expect('ホストが A の手札を書く', true, await put(A, `rooms/${code}/hands/${A.uid}`, '["s1-sin30"]'));
  expect('ホストが B の手札を書く', true, await put(A, `rooms/${code}/hands/${B.uid}`, '["s1-cos60"]'));
  const mine = expect('B が自分の手札を読む', true, await get(B, `rooms/${code}/hands/${B.uid}`));
  if (mine.ok && mine.body !== '["s1-cos60"]') console.log(`   注意: 読めた中身が想定と違います: ${JSON.stringify(mine.body)}`);
  expect('B が A の手札を読む', false, await get(B, `rooms/${code}/hands/${A.uid}`));
  expect('ホスト(A)が B の手札を読む', false, await get(A, `rooms/${code}/hands/${B.uid}`));
  expect('手札全体を読む（B）', false, await get(B, `rooms/${code}/hands`));
  expect('B が自分の手札を書く', false, await put(B, `rooms/${code}/hands/${B.uid}`, '["J1"]'));
  expect('ルーム全体を読む（A）', false, await get(A, `rooms/${code}`));

  // 5. pub
  section = '5 pub';
  expect('ホストが pub を書く', true, await put(A, `rooms/${code}/pub`, '{}'));
  expect('メンバー(B)が pub を読む', true, await get(B, `rooms/${code}/pub`));
  expect('非メンバー(C)が pub を読む', false, await get(C, `rooms/${code}/pub`));
  expect('B が pub を書く', false, await put(B, `rooms/${code}/pub`, '{"x":1}'));

  // 6. 時刻の偽装
  section = '6 時刻';
  expect('操作の at を過去の時刻にする（B）', false, await put(B, `rooms/${code}/actions/${B.uid}/k1`, { type: 'pass', at: 1 }));
  expect('操作の at を未来の時刻にする（B）', false, await put(B, `rooms/${code}/actions/${B.uid}/k1`, { type: 'pass', at: Date.now() + 600000 }));
  expect('操作の at をサーバ時刻にする（B）', true, await put(B, `rooms/${code}/actions/${B.uid}/k1`, { type: 'pass', at: SV }));
  expect('カード交換の操作 give（cardIds つき・サーバ時刻）（B）', true, await put(B, `rooms/${code}/actions/${B.uid}/k3`, { type: 'give', cardIds: ['s1-cos60'], at: SV }));
  expect('知らない操作の種類（type: hack）（B）', false, await put(B, `rooms/${code}/actions/${B.uid}/k4`, { type: 'hack', at: SV }));
  expect('give の cardIds が5枚（B）', false, await put(B, `rooms/${code}/actions/${B.uid}/k5`, { type: 'give', cardIds: ['a', 'b', 'c', 'd', 'e'], at: SV }));
  expect('他人(B)の操作を C が書く', false, await put(C, `rooms/${code}/actions/${B.uid}/k2`, { type: 'pass', at: SV }));
  expect('ホストが操作を読む', true, await get(A, `rooms/${code}/actions`));

  // 8. 古いルームの削除
  section = '8 削除';
  expect('枠がまだ指しているルームを C が消す', false, await del(C, `rooms/${code}`));
  expect('枠がまだ指しているルームを B が消す', false, await del(B, `rooms/${code}`));
  // 枠を別のコードに書き直す（期限切れで別の人に再利用された状態の代わり）
  const code3 = code === '1000' ? '1001' : String(Number(code) - 1);
  expect('ホストが自分の枠のコードを書き直す', true, await put(A, `roomSlots/${slotA}`, { code: code3, hostUid: A.uid, at: SV }));
  expect('枠が別を指したルームを C が上書きする（削除以外）', false, await put(C, `rooms/${code}/meta/status`, 'finished'));
  expect('枠が別を指したルームを C が消す（削除だけは許可）', true, await del(C, `rooms/${code}`));

  // 9. ゲームの打ち切り（ホストだけ）とホスト不在の救済（切断から60秒たったあと、メンバーが削除できる）
  //    新しいルームを作り直して確かめる（途中で61秒待つ）。「ちょうど60秒」は実際の通信では測れないので、シミュレータ（npm test）で確かめている
  section = '9 打ち切りとホスト不在';
  const code4 = String(Number(code3) > 9000 ? Number(code3) - 7 : Number(code3) + 7);
  const settings4 = { maxPlayers: 3, deckSize: 27, hint: 'none', revolution: true };
  const meta4 = { hostUid: A.uid, settings: settings4, status: 'waiting', createdAt: SV, gameNo: 0, slot: slotA };
  const r4 = await put(A, `roomSlots/${slotA}`, { code: code4, hostUid: A.uid, at: SV });
  if (!r4.ok || !(await put(A, `rooms/${code4}/meta`, meta4)).ok) throw new Error('9 用のルームを作れませんでした');
  cleanup.push([A, `rooms/${code4}`]);
  await put(A, `rooms/${code4}/seats/s0`, A.uid);
  await put(A, `rooms/${code4}/members/${A.uid}`, { name: 'A', seat: 's0', connected: true, joinedAt: SV });
  await put(B, `rooms/${code4}/seats/s1`, B.uid);
  await put(B, `rooms/${code4}/members/${B.uid}`, { name: 'B', seat: 's1', connected: true, joinedAt: SV });
  await patch(A, `rooms/${code4}`, { 'meta/status': 'playing', 'meta/gameNo': 1, pub: '{}', hostState: '{}', [`hands/${A.uid}`]: '[]', [`hands/${B.uid}`]: '[]' });
  expect('参加者(B)が status を waiting に戻す', false, await put(B, `rooms/${code4}/meta/status`, 'waiting'));
  expect('メンバーでない人(C)が status を waiting に戻す', false, await put(C, `rooms/${code4}/meta/status`, 'waiting'));
  expect('ホスト(A)がゲームを打ち切る（net.js の endGame と同じ書き方）', true,
    await patch(A, `rooms/${code4}`, { 'meta/status': 'waiting', pub: null, hostState: null, hands: null, actions: null }));
  expect('打ち切り後も members・席は残っている', true, await get(B, `rooms/${code4}/members/${B.uid}/name`));
  expect('待機室に戻ったあと、新しい人(C)が空席 s2 を取れる', true, await put(C, `rooms/${code4}/seats/s2`, C.uid));
  expect('C の席を戻す（後始末）', true, await del(C, `rooms/${code4}/seats/s2`));
  await patch(A, `rooms/${code4}`, { 'meta/status': 'playing' });
  expect('ホストの disconnectedAt に過去の時刻を書く（A）', false, await put(A, `rooms/${code4}/members/${A.uid}/disconnectedAt`, 1));
  expect('ホストの disconnectedAt を参加者(B)が書く', false, await put(B, `rooms/${code4}/members/${A.uid}/disconnectedAt`, SV));
  expect('ホストの disconnectedAt を数以外にする（A）', false, await put(A, `rooms/${code4}/members/${A.uid}/disconnectedAt`, 'いま'));
  expect('ホスト(A)が connected:false と disconnectedAt（サーバ時刻）を書く（切断の再現）', true,
    await patch(A, `rooms/${code4}/members/${A.uid}`, { connected: false, disconnectedAt: SV }));
  expect('切断の直後に参加者(B)がルームを消す（60秒未満）', false, await del(B, `rooms/${code4}`));
  expect('切断の直後にルーム外の人(C)がルームを消す', false, await del(C, `rooms/${code4}`));
  console.log('（ホスト不在が60秒たつまで 61 秒待ちます）');
  await sleep(61000);
  expect('60秒後でも、ルーム外の人(C)はルームを消せない', false, await del(C, `rooms/${code4}`));
  expect('ホスト(A)が connected:true に戻す（disconnectedAt は残したまま）', true, await patch(A, `rooms/${code4}/members/${A.uid}`, { connected: true }));
  expect('ホストが connected:true のときは、60秒後でも参加者(B)は消せない', false, await del(B, `rooms/${code4}`));
  expect('ホスト(A)が connected:false に戻す（切断）', true, await patch(A, `rooms/${code4}/members/${A.uid}`, { connected: false }));
  expect('ホスト不在が60秒以上でも、参加者(B)は削除以外（pub の書き換え）はできない', false, await put(B, `rooms/${code4}/pub`, '{"x":1}'));
  expect('ホスト不在が60秒以上：参加者(B)がルームを消す', true, await del(B, `rooms/${code4}`));
  expect('参加者(B)は枠（ホストのもの）を消せない', false, await del(B, `roomSlots/${slotA}`));
} catch (e) {
  console.log('');
  console.log(`途中で止まりました: ${e.message}`);
} finally {
  // 後始末：作ったルームと枠を消す（ユーザーはそのまま）
  for (const [u, p] of cleanup.reverse()) {
    // すでに消えたルーム（8 で C が消したもの）は飛ばす（無いルームの削除はルールで拒否されるため）
    if (p.startsWith('rooms/')) {
      const m = await get(u, `${p}/meta`);
      if (m.ok && m.body == null) continue;
    }
    const r = await del(u, p);
    if (!r.ok) console.log(`後始末で消せませんでした: ${p}（${r.status}）。Firebase コンソールで消してください`);
  }
  if (code) {
    const left = await get(A, `rooms/${code}/meta`);
    if (left.ok && left.body) console.log(`rooms/${code} が残っています。Firebase コンソールで消してください`);
  }
}

// ---- 一覧 ----
console.log('');
console.log('==== 結果 ====');
const ng = results.filter(r => !r.pass);
for (const r of results) console.log(`${r.pass ? 'OK' : 'NG'}\t${r.section}\t${r.label}\t期待:${r.expected}\t結果:${r.actual}`);
console.log('');
console.log(`OK ${results.length - ng.length} 件 / NG ${ng.length} 件`);
if (ng.length) {
  console.log('NG があります。database.rules.json が公開されているか、ルールの内容を確かめてください。');
  process.exitCode = 1;
}
