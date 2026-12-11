// 三角比大富豪 — 画面確認用のデモ状態（index.html?demo=game など）
// 実際の進行役（game.js）を使って状態を作るので、ダミーでも本物と同じ形になる。
import { createGame, applyAction, normalizeSettings } from './game.js';
import { cardFromId, shuffle } from './cards.js';
import { judgePlay } from './rules.js';

const NAMES = ['みさき', 'あおい', 'はると', 'ゆい', 'そうた'];

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function must(g, a) {
  const r = applyAction(g, a);
  if (r.error) throw new Error(`デモ作成に失敗: ${r.error}`);
  return r.state;
}

function base(n, settings, rng) {
  const members = NAMES.slice(0, n).map((name, i) => ({ id: `p${i + 1}`, name }));
  const st = normalizeSettings(settings);
  const room = { code: '0427', hostId: 'p1', settings: st, members, status: 'playing' };
  const g = createGame({ settings: st, players: members, rng, firstSeat: n - 1 });
  return { room, g };
}

export function buildDemo(kind, { hint } = {}) {
  const rng = mulberry32(7);
  const settings = { maxPlayers: 5, deckSize: 54, hint: hint || 'figure', revolution: true };

  if (kind === 'wait') {
    const st = normalizeSettings({ ...settings, maxPlayers: 4 });
    const members = NAMES.slice(0, 3).map((name, i) => ({ id: `p${i + 1}`, name }));
    return { room: { code: '4827', hostId: 'p1', settings: st, members, status: 'waiting' }, game: null, me: 'p1' };
  }

  if (kind === 'game' || kind === 'bubble' || kind === 'judge' || kind === 'judge-ng') {
    const { room, g: g0 } = base(5, settings, rng);
    let g = g0;
    // p5 が最初に1枚出す（場が空なのでどれでも合法）
    const p5card = g.hands.p5.find(id => !cardFromId(id).joker);
    g = must(g, { type: 'play', pid: 'p5', cardIds: [p5card] });
    // 公開カードを作る（p3 に10枚、自分に2枚）
    g.revealed.p3 = g.hands.p3.slice(0, 10);
    g.revealed.p1 = g.hands.p1.slice(0, 2);
    g.revealed.p4 = g.hands.p4.slice(0, 1);
    let bubble = null;
    if (kind === 'bubble') bubble = 'p3';
    if (kind === 'judge') {
      // p1 が場より弱い1枚（同じ強さを含む）を出して、p2 がチャレンジ（成功）
      const h = g.hands.p1.map(cardFromId).filter(c => !c.joker);
      const weak = h.find(c => c.rank <= g.field.rank) ?? h[0];
      g = must(g, { type: 'play', pid: 'p1', cardIds: [weak.id] });
      g = must(g, { type: 'challenge', pid: 'p2', playId: g.lastPlay.playId });
    }
    if (kind === 'judge-ng') {
      g = must(g, { type: 'challenge', pid: 'p2', playId: g.lastPlay.playId });
    }
    return { room, game: g, me: 'p1', bubble };
  }

  if (kind === 'revolution') {
    // 革命中の対戦画面（革命の状態だけを入れる）
    const { room, g: g0 } = base(5, settings, rng);
    const p5card = g0.hands.p5.find(id => !cardFromId(id).joker);
    const g = must(g0, { type: 'play', pid: 'p5', cardIds: [p5card] });
    g.revolution = true;
    return { room, game: g, me: 'p1' };
  }

  if (kind === 'result' || kind.startsWith('exchange')) {
    const n = kind === 'exchange-none' ? 5 : 4;
    const { room, g: g0 } = base(n, { ...settings, maxPlayers: n }, rng);
    let g = g0;
    for (let step = 0; step < 3000 && g.phase !== 'finished'; step++) {
      g = must(g, randomAction(g, rng));
    }
    if (kind === 'result') return { room, game: g, me: 'p1' };
    // 「もう一度」のあとのカード交換：exchange＝上位（渡すカードを選ぶ）／exchange-poor＝最下位／exchange-none＝交換なし（5人の3位）
    const next = createGame({ settings: room.settings, players: room.members, rng, prev: g });
    const rank = g.finished;
    const me = kind === 'exchange-poor' ? rank[rank.length - 1] : kind === 'exchange-none' ? rank[2] : rank[0];
    return { room, game: next, me };
  }
  return null;
}

/** ときどき反則も混ぜるランダムな手 */
function randomAction(g, rng) {
  const pid = g.turn;
  if (g.phase === 'lastCall') return { type: 'pass', pid };
  const hand = g.hands[pid];
  if (rng() < 0.2) {
    const n = g.field ? g.field.count : Math.min(hand.length, 1 + Math.floor(rng() * 2));   // 場があるときは場と同じ枚数（枚数違いは出せない）
    if (hand.length < n) return { type: 'pass', pid };
    return { type: 'play', pid, cardIds: shuffle(hand, rng).slice(0, n) };
  }
  const field = g.field ? { count: g.field.count, rank: g.field.rank, allJoker: g.field.allJoker } : null;
  const groups = {};
  for (const id of hand) { const c = cardFromId(id); (groups[c.joker ? 'J' : c.rank] ||= []).push(id); }
  const sets = [];
  for (const ids of Object.values(groups)) for (let k = 1; k <= Math.min(4, ids.length); k++) sets.push(ids.slice(0, k));
  const ok = sets.filter(ids => (!field || ids.length === field.count) && judgePlay(field, ids.map(cardFromId), { revolution: g.revolution }).legal);
  if (ok.length) return { type: 'play', pid, cardIds: ok[Math.floor(rng() * ok.length)] };
  if (g.field) return { type: 'pass', pid };
  return { type: 'play', pid, cardIds: [hand[0]] };
}
