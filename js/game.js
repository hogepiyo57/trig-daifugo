// 三角比大富豪 — 進行役（通信方式を知らない純粋なロジック）
// 状態 state と操作 action を受け取り、新しい状態を返す。
// 状態はカードIDだけで持つ（そのまま JSON / Firebase に置ける形）。
import { makeDeck, shuffle, deal, cardFromId, cardLabel, strongestCards } from './cards.js';
import { evaluatePlay, judgePlay, MAX_PLAY } from './rules.js';

export const TITLES = {
  2: ['大富豪', '大貧民'],
  3: ['大富豪', '平民', '大貧民'],
  4: ['大富豪', '富豪', '貧民', '大貧民'],
  5: ['大富豪', '富豪', '平民', '貧民', '大貧民'],
};

export const DEFAULT_SETTINGS = { maxPlayers: 4, deckSize: 54, hint: 'figure', revolution: true };

/** 人数上限に対するおすすめのデッキ */
export const recommendedDeck = maxPlayers => (maxPlayers <= 3 ? 27 : 54);

/** 設定を正規化する（枚数は人数上限で決まる：2〜3人は27枚、4〜5人は54枚） */
export function normalizeSettings(s = {}) {
  const out = { ...DEFAULT_SETTINGS, ...s };
  out.maxPlayers = Math.max(2, Math.min(5, Number(out.maxPlayers) || 4));
  out.deckSize = recommendedDeck(out.maxPlayers);
  if (!['none', 'figure', 'value'].includes(out.hint)) out.hint = 'figure';
  delete out.zeroCut;   // 0切りは廃止。古い設定に入っていても無視する
  out.revolution = !!out.revolution;
  return out;
}

const clone = o => JSON.parse(JSON.stringify(o));

// ---- カード交換（2ゲーム目から） ----

/**
 * 前のゲームの順位（1位から順のID）。交換と最初の手番に使う。
 * 前のゲームが終わっていない・順位が欠けている・メンバーが変わった（人が抜けた・入った）ときは null。
 */
export function previousRanking(prev, players) {
  if (!prev || prev.phase !== 'finished' || !Array.isArray(prev.finished) || !Array.isArray(prev.seats)) return null;
  const ids = players.map(p => p.id);
  const fin = prev.finished;
  if (fin.length !== ids.length || prev.seats.length !== ids.length || new Set(fin).size !== fin.length) return null;
  if (!ids.every(id => fin.includes(id))) return null;
  return fin.slice();
}

/**
 * 交換の組（順位 ranking は1位から順のID）。rich が上位（もらって、選んで渡す）、poor が下位（強いカードを自動で取られる）。
 *  2人：1位⇄2位（1枚）／3人：1位⇄3位（1枚）／4人：1位⇄4位（2枚）・2位⇄3位（1枚）／5人：1位⇄5位（2枚）・2位⇄4位（1枚）
 */
export function exchangePairs(ranking) {
  const n = ranking.length;
  const last = ranking[n - 1];
  if (n === 2 || n === 3) return [{ rich: ranking[0], poor: last, count: 1 }];
  if (n === 4 || n === 5) return [{ rich: ranking[0], poor: last, count: 2 }, { rich: ranking[1], poor: ranking[n - 2], count: 1 }];
  return [];
}

/**
 * ゲームを作る
 * prev（前のゲームの状態）を渡すと、順位が分かりメンバーが同じとき、カード交換の場面（phase:'exchange'）から始める。
 * そのとき最初の手番は前のゲームの最下位（firstSeat は使わない）。
 * @param {{settings, players:[{id,name}], rng?:()=>number, firstSeat?:number, prev?:object}} opt
 */
export function createGame({ settings, players, rng = Math.random, firstSeat, prev = null }) {
  const st = normalizeSettings(settings);
  if (players.length < 2) throw new Error('2人以上が必要です');
  if (players.length > 5) throw new Error('5人までです');
  const deck = shuffle(makeDeck(st.deckSize), rng);
  const dealt = deal(deck, players.length);
  const hands = {}, revealed = {};
  players.forEach((p, i) => { hands[p.id] = dealt[i].map(c => c.id); revealed[p.id] = []; });
  const ranking = previousRanking(prev, players);
  const start = ranking ? players.findIndex(p => p.id === ranking[ranking.length - 1]) : (firstSeat ?? Math.floor(rng() * players.length));
  let exchange = null;
  if (ranking) {
    // 下位の人の、いちばん強いカードを上位の人へ（もらったカードは手札の右端に入る）
    const pairs = exchangePairs(ranking).map(p => {
      const taken = strongestCards(hands[p.poor], p.count);
      hands[p.poor] = hands[p.poor].filter(id => !taken.includes(id));
      hands[p.rich] = [...hands[p.rich], ...taken];
      return { ...p, taken, given: null, done: false };
    });
    exchange = { pairs };
  }
  return {
    settings: st,
    seats: players.map(p => ({ id: p.id, name: p.name })),
    hands,
    phase: exchange ? 'exchange' : 'playing',   // exchange | playing | lastCall | finished
    turn: exchange ? null : players[start].id,
    firstTurn: players[start].id,  // 交換が終わったら、この人から
    exchange,                      // { pairs:[{ rich, poor, count, taken, given, done }] } | null（taken・given は当人だけに見せる）
    field: null,                 // { cardIds, count, rank, allJoker, by, playId }
    revolution: false,
    passed: {},
    lastPlayerId: null,
    lastPlay: null,              // { playId, by, cardIds, legal, reason, status:'open'|'closed'|'judged', snapshot }
    playCounter: 0,
    revealed,
    skip: {},
    finished: [],
    missedFouls: [],
    notice: null,                // 直近のお知らせ { seq, type, ... }
    event: null,                 // 直近のチャレンジ判定 { seq, ... }
    seq: 0,
  };
}

// ---- 補助 ----
const nameOf = (s, id) => s.seats.find(p => p.id === id)?.name ?? '？';
const isActive = (s, id) => s.seats.some(p => p.id === id) && !s.finished.includes(id);
export const activeIds = s => s.seats.map(p => p.id).filter(id => !s.finished.includes(id));

/** fromId の次の席から一周して pred を満たす最初の人（fromId 自身は最後に調べる） */
function nextSeat(s, fromId, pred) {
  const ids = s.seats.map(p => p.id);
  const i0 = ids.indexOf(fromId);
  for (let k = 1; k <= ids.length; k++) {
    const id = ids[(i0 + k) % ids.length];
    if (pred(id)) return id;
  }
  return null;
}

function fieldForJudge(s) {
  if (!s.field) return null;
  return { count: s.field.count, rank: s.field.rank, allJoker: s.field.allJoker };
}

function setNotice(s, notice) {
  s.seq += 1;
  s.notice = { seq: s.seq, ...notice };
}

function clearField(s) {
  s.field = null;
  s.passed = {};
}

/** 直前の出しのチャレンジ受付を締め切る。反則なら「見逃された反則」に記録 */
function closeWindow(s) {
  const lp = s.lastPlay;
  if (!lp || lp.status !== 'open') return;
  lp.status = 'closed';
  if (!lp.legal) {
    const cards = lp.cardIds.map(cardFromId);
    const j = judgePlay(lp.snapshot?.field ?? null, cards, { revolution: lp.snapshot?.revolution });
    s.missedFouls.push({
      playId: lp.playId, by: lp.by, name: nameOf(s, lp.by), cardIds: lp.cardIds,
      reason: lp.reason, reasonText: j.reasonText, detail: j.detail,
      lines: j.explanations.map(e => ({ text: e.text, tex: e.tex })),
    });
  }
  lp.snapshot = null;
}

/** 手番を進める（休みの人はパス扱いで飛ばす。全員パスなら場を流す） */
function advance(s, fromId) {
  let cur = fromId;
  for (let guard = 0; guard < 100; guard++) {
    let cand;
    if (s.field) {
      cand = nextSeat(s, cur, id => isActive(s, id) && !s.passed[id]);
      if (cand === null || cand === s.lastPlayerId) {
        const lp = s.lastPlayerId;
        cand = isActive(s, lp) ? lp : nextSeat(s, lp, id => isActive(s, id));
        clearField(s);
        setNotice(s, { type: 'flow', text: '全員パス。場が流れました' });
      }
    } else {
      cand = nextSeat(s, cur, id => isActive(s, id));
    }
    if (cand === null) { s.turn = null; return; }
    if (s.skip[cand]) {
      delete s.skip[cand];
      if (s.field) s.passed[cand] = true;
      setNotice(s, { type: 'skip', who: cand, text: `${nameOf(s, cand)}は1回休み` });
      cur = cand;
      continue;
    }
    s.turn = cand;
    return;
  }
  throw new Error('手番の計算が終わりません');
}

function finishGame(s) {
  closeWindow(s);
  for (const id of activeIds(s)) s.finished.push(id);
  s.phase = 'finished';
  s.turn = null;
}

function checkEnd(s) {
  const act = activeIds(s);
  if (act.length > 1) return;
  if (s.lastPlay && s.lastPlay.status === 'open') {
    // 最後の出しにもチャレンジできるよう「最終確認」をはさむ
    s.phase = 'lastCall';
    s.turn = act[0] ?? null;
  } else {
    finishGame(s);
  }
}

// ---- 操作 ----
function doPlay(s, pid, cardIds) {
  if (s.phase !== 'playing') return 'いまは出せません';
  if (s.turn !== pid) return 'あなたの番ではありません';
  if (!Array.isArray(cardIds) || cardIds.length < 1) return 'カードを選んでください';
  if (cardIds.length > MAX_PLAY) return `一度に出せるのは${MAX_PLAY}枚までです`;
  if (new Set(cardIds).size !== cardIds.length) return '同じカードが重なっています';
  // 場があるときは、場と同じ枚数だけ出せる（反則ではなく、そもそも出せない）
  const need = Number(s.field?.count) || 0;
  if (s.field && cardIds.length !== need) return `場と同じ枚数（${need}枚）だけ出せます`;
  const hand = s.hands[pid];
  if (!cardIds.every(id => hand.includes(id))) return '手札にないカードです';

  closeWindow(s);
  const cards = cardIds.map(cardFromId);
  const j = judgePlay(fieldForJudge(s), cards, { revolution: s.revolution });
  const snapshot = clone({
    field: s.field, revolution: s.revolution, passed: s.passed, lastPlayerId: s.lastPlayerId,
    finished: s.finished, phase: s.phase, skip: s.skip,
  });

  s.hands[pid] = hand.filter(id => !cardIds.includes(id));
  s.revealed[pid] = (s.revealed[pid] || []).filter(id => !cardIds.includes(id));

  const ev = evaluatePlay(cards, s.revolution);
  s.playCounter += 1;
  const playId = s.playCounter;
  s.field = { cardIds: cardIds.slice(), count: ev.count, rank: ev.rank, allJoker: ev.allJoker, by: pid, playId };
  s.lastPlayerId = pid;
  const flip = s.settings.revolution && ev.sameValue && ev.count >= 4;
  s.lastPlay = { playId, by: pid, cardIds: cardIds.slice(), legal: j.legal, reason: j.reason, status: 'open', snapshot, effects: { revolution: flip } };

  if (s.hands[pid].length === 0) s.finished.push(pid);

  if (flip) {
    s.revolution = !s.revolution;
    setNotice(s, { type: 'revolution', text: s.revolution ? '革命！ 強さが逆になりました' : '革命返し！ 強さが元に戻りました' });
  }
  if (cards.length === 1 && cards[0].joker) {
    // ジョーカー（tan 90°）の1枚出しは、1枚出しでの最強。誰も勝てないので、すぐに場を流し、出した人がもう一度出す
    clearField(s);
    setNotice(s, { type: 'flow', text: 'ジョーカー（tan 90°）で場が流れました' });
    if (s.hands[pid].length > 0 && !s.skip[pid]) s.turn = pid; else advance(s, pid);
  } else {
    advance(s, pid);
  }
  checkEnd(s);
  return null;
}

function doPass(s, pid) {
  if (s.phase === 'lastCall') {
    if (s.turn !== pid) return 'あなたの番ではありません';
    finishGame(s);
    return null;
  }
  if (s.phase !== 'playing') return 'いまはパスできません';
  if (s.turn !== pid) return 'あなたの番ではありません';
  if (!s.field) return '場が空のときはパスできません。好きな組を出してください';
  closeWindow(s);
  s.passed[pid] = true;
  advance(s, pid);
  return null;
}

function doChallenge(s, pid, playId) {
  if (s.phase === 'finished') return 'ゲームは終わっています';
  if (!s.seats.some(p => p.id === pid)) return '参加者ではありません';
  const lp = s.lastPlay;
  if (!lp) return 'チャレンジできる出しがありません';
  if (lp.playId !== playId) return 'この出しへのチャレンジは無効です（次の出しに進んでいます）';
  if (lp.status === 'judged') return 'この出しは判定済みです';
  if (lp.status !== 'open') return 'チャレンジの締め切りを過ぎています';
  if (lp.by === pid) return '自分の出しにはチャレンジできません';

  const cards = lp.cardIds.map(cardFromId);
  const snap = lp.snapshot;
  const j = judgePlay(snap.field ? { count: snap.field.count, rank: snap.field.rank, allJoker: snap.field.allJoker } : null, cards, { revolution: snap.revolution });
  const success = !lp.legal;
  lp.status = 'judged';

  if (success) {
    // 出す前の状態に戻す（革命の効果も取り消す）
    s.field = snap.field;
    s.revolution = snap.revolution;
    s.passed = snap.passed;
    s.lastPlayerId = snap.lastPlayerId;
    s.finished = snap.finished;
    s.skip = snap.skip || {};
    s.phase = 'playing';
    s.hands[lp.by] = [...s.hands[lp.by], ...lp.cardIds];
    const rv = new Set(s.revealed[lp.by] || []);
    lp.cardIds.forEach(id => rv.add(id));
    s.revealed[lp.by] = [...rv];
    s.turn = lp.by;
  } else if (s.phase === 'lastCall') {
    finishGame(s);
  } else if (isActive(s, pid)) {
    if (s.turn === pid) {
      // いま自分の番なら、この番を休みにする
      if (s.field) s.passed[pid] = true;
      setNotice(s, { type: 'skip', who: pid, text: `${nameOf(s, pid)}は1回休み` });
      advance(s, pid);
      checkEnd(s);
    } else {
      s.skip[pid] = true;
    }
  }
  lp.snapshot = null;

  s.seq += 1;
  s.event = {
    seq: s.seq, type: 'challenge', success, playId: lp.playId,
    challenger: pid, challengerName: nameOf(s, pid), by: lp.by, byName: nameOf(s, lp.by),
    cardIds: lp.cardIds, reason: j.reason, reasonText: j.reasonText, detail: j.detail,
    lines: j.explanations.map(e => ({ text: e.text, tex: e.tex })),
  };
  return null;
}

/** カード交換：上位の人（rich）が、選んだカードを下位の人に渡す。全員が渡し終えたら本番を始める */
function doGive(s, pid, cardIds) {
  if (s.phase !== 'exchange' || !s.exchange) return 'いまはカードを渡せません';
  const pair = s.exchange.pairs.find(p => p.rich === pid);
  if (!pair) return 'あなたが渡すカードはありません';
  if (pair.done) return 'もう渡しました';
  if (!Array.isArray(cardIds) || cardIds.length !== pair.count) return `渡すカードを${pair.count}枚選んでください`;
  if (!cardIds.every(id => typeof id === 'string')) return '手札にないカードです';
  if (new Set(cardIds).size !== cardIds.length) return '同じカードが重なっています';
  const hand = s.hands[pid] || [];
  if (!cardIds.every(id => hand.includes(id))) return '手札にないカードです';
  s.hands[pid] = hand.filter(id => !cardIds.includes(id));
  s.hands[pair.poor] = [...(s.hands[pair.poor] || []), ...cardIds];
  pair.given = cardIds.slice();
  pair.done = true;
  if (s.exchange.pairs.every(p => p.done)) {
    s.phase = 'playing';
    s.turn = s.firstTurn;
    setNotice(s, { type: 'exchanged', text: 'カード交換が終わりました' });
  }
  return null;
}

/**
 * 当人だけに見せる交換の中身（もらったカード・渡したカードのID）。交換の場面で、組に入っている人だけ。ほかは null
 * @returns {{ got: string[], gave: string[] } | null}
 */
export function privateExchange(s, pid) {
  if (s?.phase !== 'exchange' || !s.exchange) return null;
  const p = s.exchange.pairs.find(x => x.rich === pid || x.poor === pid);
  if (!p) return null;
  return p.rich === pid
    ? { got: p.taken.slice(), gave: (p.given || []).slice() }
    : { got: (p.given || []).slice(), gave: p.taken.slice() };
}

/**
 * 操作を適用する。元の state は変更しない。
 * action: { type:'play', pid, cardIds } | { type:'pass', pid } | { type:'challenge', pid, playId } | { type:'give', pid, cardIds }
 * @returns {{ state, error: string|null }}
 */
export function applyAction(state, action) {
  const s = clone(state);
  let error;
  switch (action?.type) {
    case 'play': error = doPlay(s, action.pid, action.cardIds); break;
    case 'pass': error = doPass(s, action.pid); break;
    case 'challenge': error = doChallenge(s, action.pid, action.playId); break;
    case 'give': error = doGive(s, action.pid, action.cardIds); break;
    default: error = '不明な操作です';
  }
  return error ? { state, error } : { state: s, error: null };
}

// ---- 見せ方（公開情報と本人の手札を分ける） ----

/** 全員に見せてよい状態（手札の中身と、まだ判定していない出しの正否は含めない） */
export function publicState(s) {
  const handCounts = {};
  for (const p of s.seats) handCounts[p.id] = s.hands[p.id].length;
  const lp = s.lastPlay;
  return {
    settings: s.settings,
    seats: s.seats,
    handCounts,
    phase: s.phase,
    turn: s.turn,
    field: s.field,
    revolution: s.revolution,
    passed: s.passed,
    lastPlay: lp ? { playId: lp.playId, by: lp.by, cardIds: lp.cardIds, status: lp.status } : null,
    revealed: s.revealed,
    skip: s.skip,
    finished: s.finished,
    missedFouls: s.phase === 'finished' ? s.missedFouls : [],
    notice: s.notice,
    event: s.event,
    standings: s.phase === 'finished' ? standings(s) : null,
    // 交換の場面：だれとだれが何枚交換するか、済んだか（カードIDは載せない）
    exchange: s.phase === 'exchange' && s.exchange
      ? { pairs: s.exchange.pairs.map(p => ({ rich: p.rich, poor: p.poor, count: p.count, done: !!p.done })) } : null,
  };
}

/** 本人の手札（カードオブジェクト）。配られた順（ランダム）のまま返す。大小を考えながら自分で並べ直すのも学習のうちなので、強さ順には並べない */
export function handOf(s, pid) {
  return (s.hands[pid] || []).map(cardFromId);
}

/** pub（公開状態）で pid がチャレンジを押せるか */
export function canChallenge(pub, pid) {
  const lp = pub?.lastPlay;
  return !!lp && lp.status === 'open' && lp.by !== pid && pub.phase !== 'finished' && pub.seats.some(p => p.id === pid);
}

/** 順位表 */
export function standings(s) {
  const titles = TITLES[s.seats.length] || [];
  return s.finished.map((id, i) => ({ id, name: nameOf(s, id), place: i + 1, title: titles[i] ?? '' }));
}

export const describePlay = ids => ids.map(id => cardLabel(cardFromId(id))).join('、');
