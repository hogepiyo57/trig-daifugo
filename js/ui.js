// 三角比大富豪 — 画面（1ページ内で切り替え）
// 通信アダプタから「公開状態」と「自分の手札」を別々に受け取って描く。
// js/firebase-config.js があればオンライン（net.js・Firebase）、無ければローカル（local-net.js）で動く。
import { createNet as createLocalNet } from './local-net.js';
import { createNet as createOnlineNet } from './net.js';
import { createSoloNet, soloGameSettings, clampOpponents, DEFAULT_PLAYER_NAME } from './solo-net.js';
import { FOUL_OPTIONS, DEFAULT_FOUL_LEVEL, normalizeFoulLevel } from './cpu.js';
import { createFirebaseBackend, isUsableConfig } from './firebase-backend.js';
import { cardTex, cardValue, valueTex } from './cards.js';
import { requirementText, MAX_PLAY } from './rules.js';
import { canChallenge, recommendedDeck, normalizeSettings, DEFAULT_SETTINGS } from './game.js';
import { buildDemo } from './demo.js';
import { buildJoinLink, readRoomParam } from './join-link.js';
import { qrMatrix, qrSvg } from './qr-view.js';
import { reconcileOrder, moveCard, applyOrder, dropIndex, indexAfterMove } from './hand-order.js';
// pub・room・members はほかの端末が書く値。innerHTML に入れるときは必ず esc / num / safeCards などを通す
import { esc, num, arr, obj, safeCard, safeCards, explainTexOf, texInlineSafe } from './safe-view.js';

/** firebase-config.js を読む（無い・空なら null） */
async function loadFirebaseConfig() {
  try {
    const m = await import('./firebase-config.js');
    const c = m.firebaseConfig ?? m.default;
    return isUsableConfig(c) ? c : null;
  } catch {
    return null;
  }
}
const startParams = new URLSearchParams(location.search);
// デモ表示（?demo=）と ?local は、設定があってもローカルで動かす
const firebaseConfig = startParams.has('demo') || startParams.has('local') ? null : await loadFirebaseConfig();
const baseNet = firebaseConfig ? createOnlineNet({ backend: createFirebaseBackend(firebaseConfig) }) : createLocalNet();
let net = baseNet;          // 1人用で遊んでいる間だけ、solo-net.js に差し替える
let badge = null;
if (net.kind === 'local') {
  badge = document.createElement('div');
  badge.className = 'mode-badge';
  badge.textContent = 'ローカルモード';
  document.body.appendChild(badge);
}
const app = document.getElementById('app');
const overlayRoot = document.getElementById('overlay-root');

let V = null; // 最新の view { room, me, pub, hand }
let drag = null;     // { id, pointerId, startX, startY, active, cards, lefts, centers, from, to, orderKey }
let dragEndAt = 0;   // 並べ替えを終えた時刻（そのあとの click を選択に使わないため）
const ui = {
  screen: 'top',             // ルーム外の画面: top | setup | join | rules | solo
  forceJoin: false,          // （開発用）ルームがあっても参加画面を出す
  setup: { ...DEFAULT_SETTINGS },
  name: '',
  soloName: DEFAULT_PLAYER_NAME,
  solo: { opponents: 2, foul: DEFAULT_FOUL_LEVEL, hint: 'figure', revolution: true, deckSize: 27 },  // 「ひとりで遊ぶ」の設定
  selected: new Set(),
  bubble: null,              // 公開カードの吹き出しを開いている席
  seenEventSeq: 0,
  seenNoticeSeq: 0,
  judge: null,               // 表示中の判定
  cover: null,               // （ローカル版）切り替え時の目隠し
  lastMe: null,
  longPressed: false,
  gameNo: null,              // （オンライン）いま表示しているゲームの番号
  seenConnSeq: 0,            // （オンライン）通信のお知らせ
  confirmClose: false,       // ホストの「退室」：ルームを閉じるかの確認を表示中
  confirmEnd: false,         // ホストの「ゲームを終了する」：確認を表示中（対戦画面）
  confirmAbandon: false,     // ホスト不在：「ルームを削除する」確認を表示中
  confirmGoneLeave: false,   // ホスト不在：「自分だけ退室する」確認を表示中
  joinCode: [],              // 参加画面の4つの箱に入れておく数字（QR のリンクの ?room= など）
  focusJoinName: false,      // 参加画面を描いたら、ニックネーム欄にフォーカスを当てる
  handOrders: new Map(),     // 手札の並び（自分で並べ替えたもの）：プレイヤーID → カードIDの配列。画面のメモリだけ（保存も通信もしない）
};

// ---------- 小道具 ----------
// tex() に渡すのは、このアプリが作った TeX だけ（カードIDから作り直したもの、値の形を確かめたもの）
function tex(src) {
  if (window.katex) return window.katex.renderToString(String(src), { throwOnError: false, trust: false, maxExpand: 100 });
  return esc(String(src).replace(/\\mathrm\{(\w+)\}/g, '$1').replace(/\^\\circ/g, '°').replace(/\\/g, ''));
}
/** ネットから来た文の $…$ を TeX にする（値の形だけ許す） */
const texInline = s => texInlineSafe(s, tex);
const HINT_LABEL = { none: 'なし', figure: '図', value: '値' };
const hintLabel = h => (Object.hasOwn(HINT_LABEL, h) ? HINT_LABEL[h] : '');
const onoff = b => (b ? 'オン' : 'オフ');
const nameOf = id => V?.room?.members.find(m => m.id === id)?.name ?? arr(V?.pub?.seats).find(p => p?.id === id)?.name ?? '？';
/** （オンライン）切断中の参加者か */
const isOffline = id => V?.room?.members.find(m => m.id === id)?.connected === false;
/** 1人用で遊んでいるか */
const isSolo = () => net.kind === 'solo';
/** 1人用の CPU の席の印（決まった HTML か空） */
const cpuTag = id => (V?.room?.members.find(m => m.id === id)?.cpu === true ? '<span class="cpu-tag">CPU</span>' : '');
const endLabel = () => (isSolo() ? 'やめる' : 'ゲームを終了する');
const leaveLabel = () => (isSolo() ? 'トップへ戻る' : '退室');
const offlineTag = id => (isOffline(id) ? '<span class="offline-tag">再接続中</span>' : '');

let toastTimer = null;
function toast(text, kind = '') {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2400);
}
async function call(p) {
  const r = await p;
  if (r && !r.ok) toast(r.error, 'error');
  return r;
}

// ---------- 単位円（ヒントの図・場の背景） ----------
function unitCircleSvg(card = null, { plain = false } = {}) {
  const parts = [];
  parts.push('<svg viewBox="-2.1 -2.1 4.2 4.2" xmlns="http://www.w3.org/2000/svg">');
  parts.push(`<line x1="-2" y1="0" x2="2" y2="0" stroke="${plain ? '#fff' : '#2B2A4C'}" stroke-width="0.04"/>`);
  parts.push(`<line x1="0" y1="-2" x2="0" y2="2" stroke="${plain ? '#fff' : '#2B2A4C'}" stroke-width="0.04"/>`);
  parts.push(`<circle cx="0" cy="0" r="1" fill="none" stroke="${plain ? '#fff' : '#2B2A4C'}" stroke-width="${plain ? 0.06 : 0.05}"/>`);
  if (card) {
    const t = card.angle * Math.PI / 180;
    const x = Math.cos(t), y = -Math.sin(t);
    const strong = f => (card.func === f ? 0.12 : 0.06);
    // tan: x=1 の直線上
    parts.push('<line x1="1" y1="-2" x2="1" y2="2" stroke="#9AA" stroke-width="0.025" stroke-dasharray="0.08 0.06"/>');
    if (card.angle !== 90) {
      const tanv = Math.tan(t);
      const ty = Math.max(-2, Math.min(2, -tanv));
      parts.push(`<line x1="0" y1="0" x2="1" y2="${ty}" stroke="#2B9348" stroke-width="0.03" stroke-dasharray="0.08 0.06"/>`);
      parts.push(`<line x1="1" y1="0" x2="1" y2="${ty}" stroke="#2B9348" stroke-width="${strong('tan')}"/>`);
    }
    parts.push(`<line x1="0" y1="0" x2="${x}" y2="0" stroke="#E64980" stroke-width="${strong('cos')}"/>`);
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${y}" stroke="#1C7ED6" stroke-width="${strong('sin')}"/>`);
    parts.push(`<line x1="0" y1="0" x2="${x}" y2="${y}" stroke="#2B2A4C" stroke-width="0.05"/>`);
    // 角の弧
    const r = 0.3, large = card.angle > 180 ? 1 : 0;
    if (card.angle > 0) parts.push(`<path d="M ${r} 0 A ${r} ${r} 0 ${large} 0 ${r * Math.cos(t)} ${-r * Math.sin(t)}" fill="none" stroke="#FF922B" stroke-width="0.05"/>`);
    parts.push(`<circle cx="${x}" cy="${y}" r="0.08" fill="#FF6B6B" stroke="#2B2A4C" stroke-width="0.03"/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

// ---------- カード ----------
function cardHtml(c, { selectable = false, selected = false, revealed = false, showValue = false } = {}) {
  const cls = ['card', c.joker ? 'joker' : c.func];
  if (selected) cls.push('selected');
  if (revealed) cls.push('revealed');
  if (!selectable) cls.push('static');
  const val = showValue ? `<span class="val">${c.joker ? '自由' : tex(valueTex(cardValue(c)))}</span>` : '';
  return `<div class="${esc(cls.join(' '))}" ${selectable ? `data-card="${esc(c.id)}"` : ''} role="button" aria-label="${esc(c.func)}${num(c.angle)}度">
    ${revealed ? '<span class="pub-band">公開</span>' : ''}
    ${c.joker ? '<span class="joker-tag">JOKER</span>' : ''}
    <span class="face">${tex(cardTex(c))}</span>${val}
  </div>`;
}

// ---------- 画面の選択 ----------
function currentScreen() {
  if (!V?.room) return ['top', 'setup', 'join', 'rules', 'solo'].includes(ui.screen) ? ui.screen : 'top';
  if (V.room.status === 'waiting') return ui.forceJoin ? 'join' : 'wait';
  if (!V.pub) return 'wait';
  if (V.pub.phase === 'finished') return 'result';
  if (V.pub.phase === 'exchange') return 'exchange';
  return 'game';
}

// ---------- 各画面 ----------
function topHtml() {
  return `<main class="lobby">
    <h1>三角比大富豪</h1>
    <p class="sub">2〜5人で対戦</p>
    <div class="stack">
      <button class="btn primary big" data-act="go" data-to="setup">ルームを作る</button>
      <button class="btn big" data-act="go" data-to="join">ルームに入る</button>
      <button class="btn big" data-act="go" data-to="solo">ひとりで遊ぶ</button>
      <button class="btn big" data-act="go" data-to="rules">ルール説明</button>
    </div>
  </main>`;
}

function segHtml(key, options, cur, disabledFn = () => false, extraFn = () => '', act = 'set') {
  return `<div class="seg">${options.map(([v, label]) =>
    `<button data-act="${act}" data-key="${key}" data-val="${v}" class="${String(cur) === String(v) ? 'on' : ''}" ${disabledFn(v) ? 'disabled' : ''}>${label}${extraFn(v)}</button>`).join('')}</div>`;
}

function setupHtml() {
  const s = ui.setup;
  const rec = recommendedDeck(s.maxPlayers);
  return `<main class="lobby">
    <h2>ルーム設定</h2>
    <div class="panel">
      <div class="setting"><span class="label">ニックネーム</span>
        <input class="text-input" id="host-name" maxlength="10" placeholder="なまえ" value="${esc(ui.name)}"></div>
      <div class="setting"><span class="label">人数上限</span>
        ${segHtml('maxPlayers', [[2, '2人'], [3, '3人'], [4, '4人'], [5, '5人']], s.maxPlayers)}</div>
      <div class="setting"><span class="label">カードの枚数</span>
        <div>${segHtml('deckSize', [[27, '27枚'], [54, '54枚']], s.deckSize, v => v === 54 && s.maxPlayers <= 3, v => (v === rec ? '<span class="tag-rec">おすすめ</span>' : ''))}
        <p class="note">27枚：1セット＋ジョーカー1枚　54枚：2セット＋ジョーカー2枚（4人以上）</p></div></div>
      <div class="setting"><span class="label">ヒント</span>
        ${segHtml('hint', [['none', 'なし'], ['figure', '図'], ['value', '値']], s.hint)}</div>
      <div class="setting"><span class="label">革命</span>
        ${segHtml('revolution', [[true, 'オン'], [false, 'オフ']], s.revolution)}</div>
    </div>
    <div class="row-btns">
      <button class="btn" data-act="go" data-to="top">戻る</button>
      <button class="btn primary big" data-act="create">ルームを作る</button>
    </div>
  </main>`;
}

/** 「ひとりで遊ぶ」の設定画面（ルーム設定画面と同じ部品） */
function soloSetupHtml() {
  const so = ui.solo;
  const gs = soloGameSettings(so);
  const total = gs.maxPlayers;
  const deck = gs.deckSize;
  const sg = (key, options, cur) => segHtml(key, options, cur, () => false, () => '', 'set-solo');
  return `<main class="lobby">
    <h2>ひとりで遊ぶ</h2>
    <div class="panel">
      <div class="setting"><span class="label">ニックネーム</span>
        <input class="text-input" id="solo-name" maxlength="10" placeholder="なまえ" value="${esc(ui.soloName)}"></div>
      <div class="setting"><span class="label">対戦相手の人数</span>
        <div>${sg('opponents', [[1, '1人'], [2, '2人'], [3, '3人'], [4, '4人']], so.opponents)}
        <p class="note">あなたを入れて合計 ${num(total)}人</p></div></div>
      <div class="setting"><span class="label">カードの枚数</span>
        <div>${segHtml('deckSize', [[27, '27枚'], [54, '54枚']], deck, v => v === 54 && total <= 3, v => (v === recommendedDeck(total) ? '<span class="tag-rec">おすすめ</span>' : ''), 'set-solo')}
        <p class="note">27枚：1セット＋ジョーカー1枚　54枚：2セット＋ジョーカー2枚（4人以上）</p></div></div>
      <div class="setting"><span class="label">ヒント</span>
        ${sg('hint', [['none', 'なし'], ['figure', '図'], ['value', '値']], so.hint)}</div>
      <div class="setting"><span class="label">革命</span>
        ${sg('revolution', [[true, 'オン'], [false, 'オフ']], so.revolution)}</div>
      <div class="setting"><span class="label">CPU の反則</span>
        <div>${sg('foul', FOUL_OPTIONS, so.foul)}
        <p class="note">CPU がわざと出せない組を出す回数の目安。気づいたらチャレンジ！</p></div></div>
    </div>
    <div class="row-btns">
      <button class="btn" data-act="go" data-to="top">戻る</button>
      <button class="btn primary big" data-act="solo-start">はじめる</button>
    </div>
  </main>`;
}

function joinHtml() {
  return `<main class="lobby join">
    <h2>ルームに入る</h2>
    <div class="panel">
      <span class="field-label">ルームコード（4桁）</span>
      <div class="code-boxes">${[0, 1, 2, 3].map(i => `<input inputmode="numeric" maxlength="1" class="code-box" data-i="${i}" autocomplete="off" value="${esc(ui.joinCode[i] ?? '')}">`).join('')}</div>
      <span class="field-label" style="margin-top:14px">ニックネーム</span>
      <input class="text-input" id="join-name" maxlength="10" placeholder="なまえ" value="${esc(ui.name)}">
    </div>
    <div class="row-btns">
      <button class="btn" data-act="join-back">戻る</button>
      <button class="btn primary big" data-act="join">入室する</button>
    </div>
  </main>`;
}

function summaryText(s) {
  return `${num(s.deckSize)}枚　人数上限 ${num(s.maxPlayers)}人　ヒント：${esc(hintLabel(s.hint))}　革命：${onoff(s.revolution)}`;
}

function devBarHtml() {
  if (net.kind !== 'local' || !V?.room) return '';
  const opts = V.room.members.map(m => `<option value="${esc(m.id)}" ${m.id === V.me ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const turnBtn = V.pub && V.pub.turn && V.pub.turn !== V.me ? '<button class="btn small" data-act="dev-turn">手番の人へ</button>' : '';
  const waitBtns = V.room.status === 'waiting'
    ? '<button class="btn small" data-act="dev-add">仮の参加者を追加</button><button class="btn small" data-act="dev-join">参加画面で入る</button>' : '';
  const hostBtns = '<button class="btn small" data-act="dev-host-toggle">ホストの切断／復帰</button><button class="btn small" data-act="dev-advance">60秒進める</button>';
  return `<div class="devbar">ローカルモード（開発用）　プレイヤーの切り替え：<select data-act="dev-switch">${opts}</select>${turnBtn}${waitBtns}${hostBtns}</div>`;
}

// 参加用の QR（同じリンクなら作り直さない）
let qrCache = { link: '', svg: '' };
/** 待機室の QR の枠。リンクが作れない・QR が作れないときは空（ルームコードの表示だけにする） */
function qrBlockHtml(code) {
  try {
    const link = buildJoinLink(location.origin + location.pathname, code);
    if (!link) return '';
    if (qrCache.link !== link) qrCache = { link, svg: qrSvg(qrMatrix(link)) };
    const svg = qrCache.svg; // 数値の座標だけで作った SVG。リンクの文字列は入っていない
    return `<div class="qr-box">${svg}<p class="qr-note">２次元コードを読み取ると、参加画面が開きます</p></div>`;
  } catch {
    return '';
  }
}

function waitHtml() {
  const r = V.room;
  const qr = qrBlockHtml(r.code);
  const isHost = V.me === r.hostId;
  const rows = [];
  const max = Math.min(5, num(r.settings.maxPlayers));
  for (let i = 0; i < max; i++) {
    const m = r.members[i];
    rows.push(m
      ? `<li>${esc(m.name)}${m.id === r.hostId ? '<span class="host-mark">ホスト</span>' : ''}${m.id === V.me ? '（あなた）' : ''}${offlineTag(m.id)}</li>`
      : '<li class="empty">空席</li>');
  }
  return `<main class="lobby">
    <h2>待機室</h2>
    <div class="wait-grid${qr ? ' has-qr' : ''}">
      <div class="wait-code">
        <p style="margin:0;font-weight:800">ルームコード</p>
        <p class="room-code">${esc(r.code)}</p>
      </div>
      ${qr}
      <p class="summary">${summaryText(r.settings)}</p>
      <div class="panel"><ul class="members">${rows.join('')}</ul></div>
    </div>
    ${isHost
      ? `<button class="btn primary big" data-act="start" ${r.members.length < 2 ? 'disabled' : ''}>ゲーム開始（${num(r.members.length)}人）</button>`
      : '<p class="waiting-msg">ホストの開始を待っています</p>'}
    <button class="btn small" data-act="leave">退室</button>
    ${devBarHtml()}
  </main>`;
}

function rulesHtml() {
  return `<main class="lobby">
    <h2>ルール説明</h2>
    <div class="panel rules-text">
      <h3>カード</h3>
      <ul>
        <li>${tex('0^\\circ')}〜${tex('180^\\circ')} の9つの角 × ${tex('\\sin, \\cos, \\tan')}。${tex('\\tan 90^\\circ')} はジョーカーです。</li>
        <li>強さは値の大きさで決まります（13段階）。いちばん弱いのは ${tex('\\tan 120^\\circ = -\\sqrt{3}')}、いちばん強いのは ${tex('\\tan 60^\\circ = \\sqrt{3}')}。</li>
        <li>値が同じカードは同じ強さです（例：${tex('\\sin 30^\\circ = \\cos 60^\\circ = \\frac{1}{2}')}）。</li>
      </ul>
      <h3>出し方</h3>
      <ul>
        <li>場と同じ枚数で、場より強い「同じ値」の組を出します。枚数が場と違うと出せません。場が空なら、好きな同じ値の組を1〜4枚出せます。</li>
        <li>出せないときや出したくないときはパス。全員がパスすると場が流れ、最後に出した人から始めます。</li>
        <li>ジョーカーは何の値にもなれます。ジョーカー1枚は、1枚出しでの最強です。出すとすぐに場が流れ、出した人がもう一度出せます。</li>
        <li>革命：同じ値を4枚以上出すと、強弱が逆になります。</li>
      </ul>
      <h3>チャレンジ</h3>
      <ul>
        <li>枚数が合っていれば、値がそろっていなくても、場より弱くても出せてしまいます。反則だと思ったら「チャレンジ」！</li>
        <li>当たり：出したカードは手札に戻り、ゲームが終わるまで「公開カード」になります。</li>
        <li>外れ：チャレンジした人は、次の手番が1回休みです。</li>
        <li>だれもチャレンジしなかった反則は、結果画面で「見逃された反則」として発表されます。</li>
      </ul>
      <h3>順位</h3>
      <ul><li>早く手札をなくした順に、大富豪・富豪・平民・貧民・大貧民です。</li></ul>
    </div>
    <button class="btn" data-act="go" data-to="top">戻る</button>
  </main>`;
}

function gameHtml() {
  const pub = V.pub, me = V.me;
  // pub はホスト端末が書く値。形を信じすぎない（設定はふつうの形に直し、配列・オブジェクトは確かめてから使う）
  const st = normalizeSettings(obj(pub.settings));
  const myTurn = pub.turn === me;
  const finished = arr(pub.finished), revealed = obj(pub.revealed), passed = obj(pub.passed), skip = obj(pub.skip);
  const handCounts = obj(pub.handCounts);
  const seatIds = arr(pub.seats).map(p => p?.id);
  const i0 = Math.max(0, seatIds.indexOf(me));
  const others = [...seatIds.slice(i0 + 1), ...seatIds.slice(0, i0)].filter(id => id !== me);

  const seats = others.map(id => {
    const done = finished.includes(id);
    const place = finished.indexOf(id) + 1;
    const turn = pub.turn === id;
    const rv = safeCards(revealed[id]);
    const cls = ['seat', turn ? 'turn' : '', passed[id] ? 'passed' : '', done ? 'done' : '', isOffline(id) ? 'offline' : ''].join(' ');
    const bubble = ui.bubble === id
      ? `<div class="bubble">${rv.length ? rv.map(c => cardHtml(c, { revealed: true })).join('') : '<span class="empty-msg">公開カードはありません</span>'}</div>` : '';
    return `<div class="${cls}">
      <div class="nm">${esc(nameOf(id))}${cpuTag(id)}</div>
      <div class="info">
        ${done ? `<span>上がり（${num(place)}位）</span>` : `<span>残り ${num(handCounts[id])}枚</span>`}
        <button class="badge ${rv.length ? 'has' : ''}" data-act="bubble" data-id="${esc(id)}">公開 ${num(rv.length)}</button>
        ${turn ? '<span class="thinking">考え中…</span>' : ''}
        ${passed[id] && !turn ? '<span>パス</span>' : ''}
        ${skip[id] ? '<span>次は休み</span>' : ''}
        ${offlineTag(id)}
      </div>${bubble}
    </div>`;
  }).join('');

  // 場
  let fieldInner;
  const lp = pub.lastPlay;
  if (pub.field) {
    fieldInner = `<div class="cards">${safeCards(pub.field.cardIds).map(c => cardHtml(c, { showValue: st.hint === 'value' })).join('')}</div>
      <div class="caption">${esc(nameOf(pub.field.by))}が出した（${num(pub.field.count)}枚）</div>`;
  } else if (lp && lp.status === 'open') {
    fieldInner = `<div class="cards stale">${safeCards(lp.cardIds).map(c => cardHtml(c, { showValue: st.hint === 'value' })).join('')}</div>
      <div class="caption flowed">${esc(nameOf(lp.by))}が出した（${num(arr(lp.cardIds).length)}枚）→ 場が流れました</div>`;
  } else {
    fieldInner = '<div class="caption">場は空です</div>';
  }
  if (st.hint === 'value' && pub.phase === 'playing') {
    fieldInner += `<div class="need">${esc(requirementText(pub.field, pub.revolution))}</div>`;
  }

  const hand = applyOrder(V.hand, ui.handOrders.get(me));   // 自分で並べ替えた順（無ければ配られた順）
  const myRevealed = new Set(arr(revealed[me]));
  const handHtml = hand.map(c => cardHtml(c, { selectable: true, selected: ui.selected.has(c.id), revealed: myRevealed.has(c.id), showValue: st.hint === 'value' })).join('');
  const n = ui.selected.size;
  const lastCall = pub.phase === 'lastCall';
  // 場があるときは、場と同じ枚数を選んだときだけ押せる（場が空なら1枚以上）
  const canPlay = myTurn && pub.phase === 'playing' && n > 0 && (!pub.field || n === num(pub.field.count));
  const canPass = myTurn && (lastCall || (pub.phase === 'playing' && !!pub.field));
  const meDone = finished.includes(me);

  // 革命中は、上に「革命中」のバッジを出し、場の枠の色を変える（もう一度革命が起きて元に戻れば消える）
  return `<main class="game${pub.revolution ? ' revolution' : ''}">
    <div class="topbar">
      ${myTurn ? '<div class="turn-band">あなたの番</div>' : ''}
      ${pub.revolution ? '<div class="rev-badge">革命中</div>' : ''}
      <div class="opts">革命：<b>${pub.revolution ? 'オン（強弱が逆）' : 'オフ'}</b>　ヒント：<b>${esc(hintLabel(st.hint))}</b>${st.revolution ? '' : '　（革命なし）'}</div>
      ${lastCall ? '<div class="last-call">最後の出しです。チャレンジするか、パスで確定</div>' : ''}
    </div>
    <div class="seats">${seats}</div>
    <div class="table">
      <div class="field">${unitCircleSvg(null, { plain: true }).replace('<svg ', '<svg class="bg-circle" ')}${fieldInner}</div>
      <div class="challenge-box">
        <button class="challenge-btn" data-act="challenge" ${canChallenge(pub, me) ? '' : 'disabled'}>チャレンジ</button>
        <small>反則だと思ったら押す。<br>外れると1回休み</small>
      </div>
    </div>
    <div class="me-line">
      <span>${esc(nameOf(me))}（あなた）</span>
      <span>${meDone ? `上がり（${num(finished.indexOf(me) + 1)}位）` : `残り ${num(hand.length)}枚`}</span>
      <span class="pub-count ${myRevealed.size ? '' : 'zero'}">公開 ${num(myRevealed.size)}</span>
      ${skip[me] ? '<span>次の手番は1回休み</span>' : ''}
      ${V.room && V.room.hostId === me ? `<button class="btn small end-game" data-act="end-game">${endLabel()}</button>` : ''}
    </div>
    <div class="hand-row">
      <div class="hand">${handHtml}</div>
      <div class="hand-btns">
        <button class="btn" data-act="pass" ${canPass ? '' : 'disabled'}>${lastCall ? 'パス（確定）' : 'パス'}</button>
        <button class="btn primary" data-act="play" ${canPlay ? '' : 'disabled'}>出す（${num(n)}枚）</button>
      </div>
    </div>
    ${devBarHtml()}
  </main>`;
}

/** カード交換の組（pub の値。形を確かめてから使う） */
const exchangePairsOf = pub => arr(obj(pub?.exchange).pairs).map(p => obj(p));
/** カード交換で、自分がまだ渡していない上位の組（無ければ null） */
function myGivePair() {
  if (V?.pub?.phase !== 'exchange') return null;
  return exchangePairsOf(V.pub).find(p => p.rich === V.me && !p.done) ?? null;
}

/** カード交換の画面（2ゲーム目から。対戦画面と同じ卓の色） */
function exchangeHtml() {
  const pub = V.pub, me = V.me;
  const st = normalizeSettings(obj(pub.settings));
  const showValue = st.hint === 'value';
  const pairs = exchangePairsOf(pub);
  const mine = pairs.find(p => p.rich === me || p.poor === me);
  const ex = obj(V.exchange);
  const got = safeCards(ex.got), gave = safeCards(ex.gave);
  const giving = myGivePair();
  const rowOf = cs => `<div class="xchg-cards">${cs.map(c => cardHtml(c, { showValue })).join('')}</div>`;   // cs は safeCards を通したカード
  let msg;
  if (!mine) {
    msg = '<p class="xchg-msg">交換はありません。ほかの人の交換を待っています</p>';
  } else if (mine.rich === me) {
    msg = `<p class="xchg-msg">${esc(nameOf(mine.poor))}さんから、強いカード${num(mine.count)}枚をもらいました</p>${rowOf(got)}`
      + (giving
        ? `<p class="xchg-msg">${esc(nameOf(mine.poor))}さんに渡すカード（${num(mine.count)}枚）を、手札から選ぶ</p>`
        : `<p class="xchg-msg">${esc(nameOf(mine.poor))}さんに渡しました。ほかの人の交換を待っています</p>${rowOf(gave)}`);
  } else {
    msg = `<p class="xchg-msg">${esc(nameOf(mine.rich))}さんに、強いカード${num(mine.count)}枚を渡しました</p>${rowOf(gave)}`
      + (mine.done
        ? `<p class="xchg-msg">${esc(nameOf(mine.rich))}さんから${num(mine.count)}枚もらいました。ほかの人の交換を待っています</p>${rowOf(got)}`
        : `<p class="xchg-msg">${esc(nameOf(mine.rich))}さんが渡すカードを選んでいます</p>`);
  }
  // だれとだれが交換しているか（名前だけ。カードは載せない）
  const list = pairs.map(p => `<li>${esc(nameOf(p.rich))} ⇄ ${esc(nameOf(p.poor))}（${num(p.count)}枚）${p.done ? '<span class="xchg-state done">済</span>' : '<span class="xchg-state">交換中</span>'}</li>`).join('');
  const hand = applyOrder(V.hand, ui.handOrders.get(me));
  const handHtml = hand.map(c => cardHtml(c, { selectable: true, selected: !!giving && ui.selected.has(c.id), showValue })).join('');
  const n = ui.selected.size;
  const canGive = !!giving && n === num(giving.count);
  return `<main class="game xchg">
    <div class="xchg-center">
      <h2 class="xchg-title">カード交換</h2>
      <ul class="xchg-pairs">${list}</ul>
      ${msg}
    </div>
    <div class="me-line">
      <span>${esc(nameOf(me))}（あなた）</span>
      <span>残り ${num(hand.length)}枚</span>
      ${V.room && V.room.hostId === me ? `<button class="btn small end-game" data-act="end-game">${endLabel()}</button>` : ''}
    </div>
    <div class="hand-row">
      <div class="hand">${handHtml}</div>
      <div class="hand-btns">
        ${giving ? `<button class="btn primary" data-act="give" ${canGive ? '' : 'disabled'}>渡す（${num(n)}枚）</button>` : ''}
      </div>
    </div>
    ${devBarHtml()}
  </main>`;
}

function resultHtml() {
  const pub = V.pub;
  const rows = arr(pub.standings).map(r => obj(r)).map(r =>
    `<tr class="${num(r.place) === 1 ? 'first' : ''}"><td>${num(r.place)}位</td><td>${esc(r.title)}</td><td>${esc(r.name)}${r.id === V.me ? '（あなた）' : ''}</td></tr>`).join('');
  const missed = arr(pub.missedFouls).map(f => obj(f));
  // 式は pub の TeX を使わず、カードIDから作り直す
  const fouls = missed.length
    ? `<ul class="fouls">${missed.map(f => `<li>
        <div class="who">${esc(f.name)}</div>
        <div class="eqs">${explainTexOf(f.cardIds).map(t => `<span>${tex(t)}</span>`).join('')}</div>
        <div class="why">${esc(f.reasonText)}　${texInline(f.detail)}</div></li>`).join('')}</ul>`
    : '<p style="margin:0;font-weight:700">見逃された反則はありませんでした。</p>';
  return `<main class="lobby">
    <h2>結果</h2>
    <div class="panel"><table class="result-table">${rows}</table></div>
    <div class="panel"><h3 style="margin:0 0 10px">見逃された反則</h3>${fouls}</div>
    <div class="row-btns">
      <button class="btn primary big" data-act="rematch">もう一度</button>
      <button class="btn" data-act="leave">${leaveLabel()}</button>
    </div>
    ${devBarHtml()}
  </main>`;
}

// ---------- 重ねる画面 ----------
function judgeHtml(ev) {
  // 式は pub の TeX を使わず、カードIDから作り直す
  const lines = explainTexOf(ev.cardIds).map(t => `<li>${tex(t)}</li>`).join('');
  const result = ev.success
    ? `手札に戻り、ゲームが終わるまで公開カードになります。${esc(ev.byName)}の手番に戻ります`
    : `${esc(ev.challengerName)}は、次の手番が1回休みです`;
  return `<div class="overlay"><div class="dialog">
    <div class="stamp ${ev.success ? 'ok' : 'ng'}">${ev.success ? 'チャレンジ成功' : 'チャレンジ失敗'}</div>
    <div>${esc(ev.challengerName)} → ${esc(ev.byName)}の出し</div>
    <ul class="judge-lines">${lines}</ul>
    <div class="judge-reason">${ev.success ? `反則：${esc(ev.reasonText)}` : '反則ではありませんでした'}</div>
    ${ev.detail ? `<div class="judge-detail">${texInline(ev.detail)}</div>` : ''}
    <div class="judge-result">${result}</div>
    <button class="btn primary" data-act="judge-close">閉じる</button>
  </div></div>`;
}

/** ホストの「退室」：ルームを閉じるかの確認 */
function confirmCloseHtml() {
  return `<div class="overlay"><div class="dialog">
    <h2 style="margin:0">ルームを閉じますか？</h2>
    <p style="margin:0;font-weight:700">あなたはホストです。退室するとルームは削除され、全員がトップに戻ります。</p>
    <div class="row-btns">
      <button class="btn" data-act="close-cancel">やめる</button>
      <button class="btn primary" data-act="close-ok">閉じて退室</button>
    </div>
  </div></div>`;
}

/** ホストの「ゲームを終了する」：途中で打ち切って待機室に戻すかの確認 */
function confirmEndHtml() {
  if (isSolo()) {
    return `<div class="overlay"><div class="dialog">
    <h2 style="margin:0">ひとりで遊ぶのをやめますか？</h2>
    <p style="margin:0;font-weight:700">いまのゲームは終わり、トップに戻ります。</p>
    <div class="row-btns">
      <button class="btn" data-act="end-cancel">つづける</button>
      <button class="btn primary" data-act="end-ok">トップに戻る</button>
    </div>
  </div></div>`;
  }
  return `<div class="overlay"><div class="dialog">
    <h2 style="margin:0">ゲームを終了しますか？</h2>
    <p style="margin:0;font-weight:700">途中で打ち切って、全員が待機室に戻ります。ルームは残ります。</p>
    <div class="row-btns">
      <button class="btn" data-act="end-cancel">やめる</button>
      <button class="btn primary" data-act="end-ok">終了する</button>
    </div>
  </div></div>`;
}

/** ホスト不在：待たずに自分だけ退室するかの確認（ルームは削除しない） */
function confirmGoneLeaveHtml() {
  return `<div class="overlay"><div class="dialog">
    <h2 style="margin:0">退室しますか？</h2>
    <p style="margin:0;font-weight:700">ホストの接続が切れています。あなただけが退室します。ルームは残るので、同じコードで入り直せば戻れます。</p>
    <div class="row-btns">
      <button class="btn" data-act="gone-leave-cancel">やめる</button>
      <button class="btn primary" data-act="gone-leave-ok">退室する</button>
    </div>
  </div></div>`;
}

/** ホスト不在：ルームを削除して全員トップに戻すかの確認 */
function confirmAbandonHtml() {
  return `<div class="overlay"><div class="dialog">
    <h2 style="margin:0">ルームを削除しますか？</h2>
    <p style="margin:0;font-weight:700">ホストがいません。ルームを削除して、全員がトップに戻ります。</p>
    <div class="row-btns">
      <button class="btn" data-act="abandon-cancel">やめる</button>
      <button class="btn primary" data-act="abandon-ok">削除する</button>
    </div>
  </div></div>`;
}

/** ホスト不在の状態（ホスト以外の端末だけ）。{ gone, canDelete } */
function hostState() {
  const st = V?.room && net.hostStatus ? net.hostStatus() : null;
  return { gone: !!st?.gone, canDelete: !!st?.canDelete };
}

/** 画面の上に出す、ホスト不在のお知らせ。60秒たつと「ゲームを終了する」ボタンも出る */
function hostBarHtml() {
  const st = hostState();
  if (!st.gone) return '';
  return `<div class="host-gone-bar" role="status"><span>ホストの接続が切れています。戻るのを待っています</span><button class="btn small" data-act="gone-leave">退室</button>${st.canDelete ? '<button class="btn small" data-act="abandon">ゲームを終了する</button>' : ''}</div>`;
}

function coverHtml(pid) {
  return `<div class="overlay cover"><div class="dialog">
    <h2 style="margin:0">${esc(nameOf(pid))}の画面に切り替えます</h2>
    <p style="margin:0;font-weight:700">${esc(nameOf(pid))}以外の人は画面を見ないでください。</p>
    <button class="btn primary big" data-act="cover-open">${esc(nameOf(pid))}として表示する</button>
  </div></div>`;
}

// ---------- 描画 ----------
let hostKey = '';   // 画面に出しているホスト不在の状態（変わったときだけ描き直す）
const hostKeyOf = st => (st.gone ? (st.canDelete ? 'gone-delete' : 'gone') : '');
function render() {
  // 手札をドラッグしている間は、描き直さない（つかんだカードが消えて操作が途切れるため）。離したあとに描き直す
  if (drag?.active) return;
  const scr = currentScreen();
  const html = { top: topHtml, setup: setupHtml, solo: soloSetupHtml, join: joinHtml, rules: rulesHtml, wait: waitHtml, game: gameHtml, exchange: exchangeHtml, result: resultHtml }[scr]();
  const host = hostState();
  hostKey = hostKeyOf(host);
  app.innerHTML = html + hostBarHtml();
  if (scr !== 'game' && scr !== 'exchange') ui.confirmEnd = false;   // 「ゲームを終了する」は交換の画面でも使える
  if (!host.gone) { ui.confirmAbandon = false; ui.confirmGoneLeave = false; }
  let ov = '';
  if (ui.confirmClose && (scr === 'wait' || scr === 'result')) ov = confirmCloseHtml();
  else if (ui.confirmEnd) ov = confirmEndHtml();
  else if (ui.confirmGoneLeave) ov = confirmGoneLeaveHtml();
  else if (ui.confirmAbandon) ov = confirmAbandonHtml();
  else if (ui.cover) ov = coverHtml(ui.cover);
  else if (ui.judge && (scr === 'game' || scr === 'result')) ov = judgeHtml(ui.judge);
  overlayRoot.innerHTML = ov;
  requestAnimationFrame(afterRender);
}

function afterRender() {
  const scale = Math.max(0.72, Math.min(1.35, window.innerWidth / 1024));
  const field = app.querySelector('.field');
  if (field) {
    const cw = 84 * scale;
    setCardVars(field, cw);
  }
  const hand = app.querySelector('.hand');
  if (hand) layoutHand(hand, scale);
  fitFaces();
  // QR のリンクから開いたときは、参加画面のニックネーム欄にフォーカスを当てる（1回だけ）
  if (ui.focusJoinName) {
    const nameInput = app.querySelector('#join-name');
    if (nameInput) {
      ui.focusJoinName = false;
      nameInput.focus();
      nameInput.setSelectionRange(nameInput.value.length, nameInput.value.length);
    }
  }
}

function setCardVars(el, cw) {
  el.style.setProperty('--cw', `${cw}px`);
  el.style.setProperty('--ch', `${cw * 104 / 72}px`);
  el.style.setProperty('--cfs', `${cw * 22 / 72}px`);
}

/** 手札が1行に収まるよう、画面幅からカードの大きさを決める */
function layoutHand(hand, scale) {
  const n = hand.children.length;
  const avail = hand.clientWidth;
  const gap = 6;
  let cw = 72 * scale;
  if (n > 0) {
    const fit = (avail - gap * (n - 1)) / n;
    if (fit < cw) cw = Math.max(fit, 46);
  }
  setCardVars(hand, cw);
  if (n > 1 && n * cw + gap * (n - 1) > avail) {
    hand.classList.add('overlap');
    hand.style.setProperty('--overlap', `${(avail - n * cw) / (n - 1)}px`);
  } else {
    hand.classList.remove('overlap');
  }
}

/** 式が1行でカードからはみ出すときだけ文字を小さくする */
function fitFaces() {
  document.querySelectorAll('.card .face').forEach(face => {
    face.style.fontSize = '';
    const card = face.parentElement;
    const avail = card.clientWidth - 6;
    const w = face.scrollWidth;
    if (w > avail && w > 0) {
      const fs = parseFloat(getComputedStyle(face).fontSize);
      face.style.fontSize = `${Math.floor(fs * avail / w * 10) / 10}px`;
    }
  });
}

// ---------- 状態の受け取り ----------
function onView(v) {
  const prevMe = V?.me;
  const hadRoom = !!V?.room;
  const prevPub = V?.pub;
  V = v;
  // 手札の並び：新しいゲーム（前が進行中でなかった／ゲーム番号が変わった）なら配られた順に戻す。
  // 同じゲームの中では、消えたカードを外し、増えたカード（チャレンジで戻ったもの）を右端に入れる
  const newGame = !prevPub || prevPub.phase === 'finished'
    || (v.room?.gameNo !== undefined && ui.gameNo !== null && v.room.gameNo !== ui.gameNo);
  if (newGame || !v.room) ui.handOrders.clear();
  if (v.me) ui.handOrders.set(v.me, reconcileOrder(ui.handOrders.get(v.me), v.hand.map(c => c.id)));
  // ルームが無くなったら（ホストが閉じた・自分が退室した）トップに戻る
  if (hadRoom && !v.room) { ui.screen = 'top'; ui.forceJoin = false; }
  if (!v.room) { ui.confirmClose = false; ui.confirmEnd = false; ui.confirmAbandon = false; }
  // ゲームが打ち切られて待機室に戻ったら、前のゲームの判定は出さない
  if (v.room?.status === 'waiting') ui.judge = null;
  // すでにルームに入っている（リロードで戻れた）ときは、?room= より復帰を優先する
  if (v.room) { ui.joinCode = []; ui.focusJoinName = false; }
  if (prevMe !== v.me) { ui.selected.clear(); ui.bubble = null; }
  // カード交換から本番に移ったら、交換で選んでいたカードの選択は残さない
  if (prevPub?.phase === 'exchange' && v.pub?.phase !== 'exchange') ui.selected.clear();
  // （オンライン）通信のお知らせ（「ルームが閉じられました」など）
  if (v.conn && v.conn.seq > ui.seenConnSeq) {
    ui.seenConnSeq = v.conn.seq;
    if (v.conn.message) toast(v.conn.message, v.conn.kind);
  }
  // （オンライン）ゲームが変わったら判定・お知らせの既読を数え直す。
  // 開いた直後は、すでに出ていた判定やお知らせを出し直さない。
  const gameNo = v.room?.gameNo;
  if (gameNo !== undefined && gameNo !== ui.gameNo) {
    if (ui.gameNo === null) {
      ui.seenEventSeq = v.pub?.event?.seq ?? 0;
      ui.seenNoticeSeq = v.pub?.notice?.seq ?? 0;
      ui.gameNo = v.pub ? gameNo : ui.gameNo;
    } else {
      ui.seenEventSeq = 0; ui.seenNoticeSeq = 0; ui.judge = null; ui.gameNo = gameNo;
    }
  }
  if (!v.room) ui.gameNo = null;
  // 手札にないカードは選択から外す
  const ids = new Set(v.hand.map(c => c.id));
  for (const id of [...ui.selected]) if (!ids.has(id)) ui.selected.delete(id);
  if (v.pub?.event && v.pub.event.seq > ui.seenEventSeq) ui.judge = v.pub.event;
  if (v.pub?.notice && v.pub.notice.seq > ui.seenNoticeSeq) {
    ui.seenNoticeSeq = v.pub.notice.seq;
    if (v.pub.phase !== 'finished') toast(v.pub.notice.text);
  }
  if (!v.room) { ui.judge = null; ui.cover = null; }
  render();
}
let unsubscribe = net.subscribe(onView);

/** 通信アダプタを差し替える（1人用の開始と終了。ゲームの画面の状態は初期化する） */
function switchNet(next) {
  unsubscribe();
  net = next;
  V = null;
  ui.seenEventSeq = 0; ui.seenNoticeSeq = 0; ui.judge = null; ui.gameNo = null;
  ui.selected.clear(); ui.bubble = null; ui.handOrders.clear();
  ui.confirmEnd = false; ui.confirmClose = false;
  if (badge) badge.hidden = isSolo();
  unsubscribe = net.subscribe(onView);
}

/** 1人用をやめてトップへ戻る（通信アダプタを元に戻す） */
async function exitSolo() {
  await net.leave();
  ui.screen = 'top';
  switchNet(baseNet);
}

// ---------- 操作 ----------
document.addEventListener('click', async e => {
  const cardEl = e.target.closest('.hand .card[data-card]');
  if (cardEl) {
    // ドラッグで並べ替えたあとに出る click は、選択に使わない
    if (dragEndAt && performance.now() - dragEndAt < 400) { dragEndAt = 0; ui.longPressed = false; return; }
    if (ui.longPressed) { ui.longPressed = false; return; }
    const id = cardEl.dataset.card;
    if (V?.pub?.phase === 'exchange') {
      // カード交換：選べるのは、まだ渡していない上位の人だけ。渡す枚数まで
      const gp = myGivePair();
      if (!gp) return;
      const lim = num(gp.count);
      if (ui.selected.has(id)) ui.selected.delete(id);
      else if (ui.selected.size >= lim) { toast(`渡すのは${num(lim)}枚です`, 'error'); return; }
      else ui.selected.add(id);
      render();
      return;
    }
    if (ui.selected.has(id)) ui.selected.delete(id);
    else if (ui.selected.size >= MAX_PLAY) { toast(`一度に出せるのは${MAX_PLAY}枚までです`, 'error'); return; }
    else ui.selected.add(id);
    render();
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT') {
    if (ui.bubble && !e.target.closest('.bubble')) { ui.bubble = null; render(); }
    return;
  }
  const act = el.dataset.act;
  switch (act) {
    case 'go': ui.screen = el.dataset.to; ui.joinCode = []; render(); break;
    case 'set': {
      const key = el.dataset.key;
      let val = el.dataset.val;
      if (key === 'maxPlayers' || key === 'deckSize') val = Number(val);
      if (key === 'revolution') val = val === 'true';
      ui.setup = normalizeSettings({ ...ui.setup, [key]: val, ...(key === 'maxPlayers' ? { deckSize: recommendedDeck(val) } : {}) });
      render();
      break;
    }
    case 'set-solo': {
      const key = el.dataset.key;
      const val = el.dataset.val;
      const so = { ...ui.solo };
      if (key === 'opponents') { so.opponents = clampOpponents(val); so.deckSize = recommendedDeck(so.opponents + 1); }
      else if (key === 'deckSize') so.deckSize = Number(val) === 27 ? 27 : 54;
      else if (key === 'revolution') so[key] = val === 'true';
      else if (key === 'hint') so.hint = soloGameSettings({ hint: val }).hint;
      else if (key === 'foul') so.foul = normalizeFoulLevel(val);
      ui.solo = so;
      render();
      break;
    }
    case 'solo-start': {
      const name = (document.getElementById('solo-name')?.value || '').trim() || DEFAULT_PLAYER_NAME;
      ui.soloName = name;
      const solo = createSoloNet();
      switchNet(solo);
      await call(solo.start({ name, ...ui.solo }));
      break;
    }
    case 'create': {
      const name = (document.getElementById('host-name')?.value || '').trim();
      if (!name) { toast('ニックネームを入れてください', 'error'); return; }
      ui.name = name;
      await call(net.createRoom(ui.setup, name));
      break;
    }
    case 'join': {
      const code = [...document.querySelectorAll('.code-box')].map(i => i.value).join('');
      const name = (document.getElementById('join-name')?.value || '').trim();
      if (!/^\d{4}$/.test(code)) { toast('ルームコードは4桁の数字です', 'error'); return; }
      if (!name) { toast('ニックネームを入れてください', 'error'); return; }
      const r = await call(net.joinRoom(code, name));
      if (r?.ok) { ui.forceJoin = false; ui.joinCode = []; clearRoomParam(); render(); }
      break;
    }
    case 'join-back':
      if (ui.forceJoin) ui.forceJoin = false; else ui.screen = 'top';
      ui.joinCode = [];
      render();
      break;
    case 'start': await call(net.startGame()); break;
    case 'leave':
      if (isSolo()) { await exitSolo(); break; }
      // ホストの退室はルームの削除になるので、先に確認する。ホスト以外はその人だけ退室
      if (V?.room && V.room.hostId === V.me) { ui.confirmClose = true; render(); break; }
      ui.screen = 'top'; ui.judge = null; await call(net.leave());
      break;
    case 'close-cancel': ui.confirmClose = false; render(); break;
    case 'close-ok': ui.confirmClose = false; ui.screen = 'top'; ui.judge = null; await call(net.leave()); break;
    case 'end-game': ui.confirmEnd = true; render(); break;
    case 'end-cancel': ui.confirmEnd = false; render(); break;
    case 'end-ok':
      if (isSolo()) { await exitSolo(); break; }
      ui.confirmEnd = false; ui.judge = null; ui.seenEventSeq = 0; ui.seenNoticeSeq = 0; ui.selected.clear(); ui.bubble = null;
      await call(net.endGame());
      render();
      break;
    case 'gone-leave': ui.confirmGoneLeave = true; render(); break;
    case 'gone-leave-cancel': ui.confirmGoneLeave = false; render(); break;
    case 'gone-leave-ok': ui.confirmGoneLeave = false; ui.screen = 'top'; ui.judge = null; await call(net.leave()); break;
    case 'abandon': ui.confirmAbandon = true; render(); break;
    case 'abandon-cancel': ui.confirmAbandon = false; render(); break;
    case 'abandon-ok': ui.confirmAbandon = false; ui.screen = 'top'; ui.judge = null; await call(net.closeAbandoned()); break;
    case 'rematch': ui.judge = null; ui.seenEventSeq = 0; ui.seenNoticeSeq = 0; await call(net.rematch()); break;
    case 'play': {
      const ids = [...ui.selected];
      const r = await call(net.play(ids));
      if (r?.ok) { ui.selected.clear(); render(); }
      break;
    }
    case 'give': {
      const ids = [...ui.selected];
      const r = await call(net.give(ids));
      if (r?.ok) { ui.selected.clear(); render(); }
      break;
    }
    case 'pass': await call(net.pass()); break;
    case 'challenge': {
      const lp = V?.pub?.lastPlay;
      if (lp) await call(net.challenge(lp.playId));
      break;
    }
    case 'bubble': ui.bubble = ui.bubble === el.dataset.id ? null : el.dataset.id; render(); break;
    case 'judge-close': ui.seenEventSeq = ui.judge?.seq ?? ui.seenEventSeq; ui.judge = null; render(); break;
    case 'cover-open': ui.cover = null; render(); break;
    case 'dev-add': await call(Promise.resolve(net.dev.addDummy())); break;
    case 'dev-join': ui.forceJoin = true; render(); break;
    case 'dev-host-toggle': if (V?.room) await call(Promise.resolve(net.dev.setHostOffline(!isOffline(V.room.hostId)))); break;
    case 'dev-advance': await call(Promise.resolve(net.dev.advanceClock(60000))); break;
    case 'dev-turn': if (V?.pub?.turn) devSwitch(V.pub.turn); break;
    default: break;
  }
});

function devSwitch(pid) {
  if (pid === V?.me) return;
  const r = net.dev.switchTo(pid);
  if (r.ok) { ui.cover = pid; render(); }
}

document.addEventListener('change', e => {
  if (e.target.matches('select[data-act="dev-switch"]')) devSwitch(e.target.value);
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'host-name' || t.id === 'join-name') ui.name = t.value;
  if (t.id === 'solo-name') ui.soloName = t.value;
  if (t.classList.contains('code-box')) {
    t.value = t.value.replace(/\D/g, '').slice(-1);
    // 描き直されても入れた数字が消えないよう、箱の中身を覚えておく
    ui.joinCode = [...document.querySelectorAll('.code-box')].map(b => b.value);
    if (t.value) t.parentElement.querySelector(`.code-box[data-i="${Number(t.dataset.i) + 1}"]`)?.focus();
  }
});
document.addEventListener('keydown', e => {
  const t = e.target;
  if (t.classList?.contains('code-box') && e.key === 'Backspace' && !t.value) {
    t.parentElement.querySelector(`.code-box[data-i="${Number(t.dataset.i) - 1}"]`)?.focus();
  }
});

// ---------- ヒント「図」：長押しで単位円 ----------
let pressTimer = null;
let pop = null;
function hidePop() { clearTimeout(pressTimer); pressTimer = null; pop?.remove(); pop = null; }
document.addEventListener('pointerdown', e => {
  const cardEl = e.target.closest('.hand .card[data-card]');
  if (!cardEl || V?.pub?.settings.hint !== 'figure') return;
  hidePop();
  pressCard = cardEl;
  ui.longPressed = false;
  pressTimer = setTimeout(() => {
    const c = safeCard(cardEl.dataset.card);
    if (!c) return;
    ui.longPressed = true;
    pop = document.createElement('div');
    pop.className = 'hint-pop';
    pop.innerHTML = `${unitCircleSvg(c)}<div class="cap">${tex(cardTex(c))}</div>`;
    document.body.appendChild(pop);
    const r = cardEl.getBoundingClientRect();
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pw - 8, r.left + r.width / 2 - pw / 2))}px`;
    pop.style.top = `${Math.max(8, r.top - ph - 26)}px`;
  }, 500);
});
let pressCard = null;
['pointerup', 'pointercancel'].forEach(t => document.addEventListener(t, () => { if (pressTimer || pop) hidePop(); }, true));
document.addEventListener('pointerleave', e => { if (e.target === pressCard && (pressTimer || pop)) hidePop(); }, true);
document.addEventListener('contextmenu', e => { if (e.target.closest('.card')) e.preventDefault(); });

// ---------- 手札の並べ替え（ドラッグ。指でもマウスでも同じ Pointer Events） ----------
// 8px 未満の動きはタップ（これまでどおり選択）。8px 以上動いたら並べ替えで、選択は変えず、ヒントも閉じる。
// ドラッグ中は DOM を作り直さず、translate でカードを動かす（位置は横座標だけで決める）。離したときに確定する。
const DRAG_THRESHOLD = 8;

function endDrag(commit) {
  const d = drag;
  drag = null;
  if (!d?.active) return;
  for (const el of d.cards) { el.style.translate = ''; el.style.scale = ''; el.classList.remove('dragging'); }
  d.hand?.classList.remove('sorting');
  dragEndAt = performance.now();
  ui.longPressed = false;
  const cur = ui.handOrders.get(V?.me);
  // ドラッグ中に手札が変わっていたら（チャレンジで戻ったなど）、動かさない
  if (commit && cur && d.to !== d.from && cur.join('|') === d.orderKey) ui.handOrders.set(V.me, moveCard(cur, d.from, d.to));
  render();
}

function startDrag() {
  const cards = [...app.querySelectorAll('.hand .card[data-card]')];
  const from = cards.findIndex(el => el.dataset.card === drag.id);
  if (from < 0) return false;
  const rects = cards.map(el => el.getBoundingClientRect());
  Object.assign(drag, {
    active: true, cards, from, to: from, hand: cards[from].parentElement,
    lefts: rects.map(r => r.left), centers: rects.map(r => r.left + r.width / 2),
    orderKey: (ui.handOrders.get(V?.me) ?? []).join('|'),
  });
  hidePop();
  ui.longPressed = false;
  try { cards[from].setPointerCapture(drag.pointerId); } catch { /* つかめなくても、document で受け取る */ }
  drag.hand.classList.add('sorting');
  cards[from].classList.add('dragging');
  return true;
}

document.addEventListener('pointerdown', e => {
  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const cardEl = e.target.closest?.('.hand .card[data-card]');
  if (drag) endDrag(false);   // 前の操作の後始末が残っていたら捨てる
  if (!cardEl || overlayRoot.firstElementChild) return;   // 判定・確認などの重ね画面があるときは並べ替えない
  drag = { id: cardEl.dataset.card, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false };
});

document.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
  if (!drag.active) {
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (!startDrag()) { drag = null; return; }
  }
  const el = drag.cards[drag.from];
  const ty = Math.max(-80, Math.min(30, dy));
  el.style.translate = `${num(dx)}px ${num(ty)}px`;
  el.style.scale = '1.08';
  const to = dropIndex(drag.centers, drag.from, e.clientX);
  if (to === drag.to) return;
  drag.to = to;
  drag.cards.forEach((c, i) => {
    if (i === drag.from) return;
    const j = indexAfterMove(i, drag.from, to);
    c.style.translate = j === i ? '' : `${num(drag.lefts[j] - drag.lefts[i])}px 0`;
  });
});

document.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.pointerId) endDrag(true); });
document.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.pointerId) endDrag(false); });

window.addEventListener('resize', () => requestAnimationFrame(afterRender));

// ホスト不在の表示は、時間がたつと変わる（60秒でボタンが出る）。変わったときだけ描き直す
setInterval(() => {
  if (!V?.room) return;
  const st = hostState();
  if (hostKeyOf(st) !== hostKey) render();
}, 1000);

// ---------- QR の参加リンク（?room=4827）から開いたとき ----------
/** 入室できたら、アドレスバーの ?room= を消す（ほかの ?demo= などは残す）。復帰はルームコードの保存で行うので影響しない */
function clearRoomParam() {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has('room')) return;
    u.searchParams.delete('room');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch { /* 消せなくても困らない */ }
}

// ---------- デモ表示（?demo=game など。画面確認用） ----------
const params = new URLSearchParams(location.search);
const demo = params.get('demo');
const roomParam = readRoomParam(location.search);
if (roomParam && !demo && !V?.room) {
  // 正しい形のコードなら、トップではなく参加画面を開いてコードを入れておく。
  // すでにルームに入っている端末は、currentScreen() が復帰を優先する（subscribe でも後から取り消す）
  ui.screen = 'join';
  ui.joinCode = [...roomParam];
  ui.focusJoinName = true;
  render();
}
if (demo) {
  if (['top', 'setup', 'join', 'rules', 'solo'].includes(demo)) { ui.screen = demo; render(); }
  else {
    const d = buildDemo(demo, { hint: params.get('hint') });
    if (d) {
      net.dev.inject(d.room, d.game, d.me);
      if (d.bubble) { ui.bubble = d.bubble; render(); }
    }
  }
}
