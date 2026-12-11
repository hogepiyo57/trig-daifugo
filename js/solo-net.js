// 三角比大富豪 — 1人用（CPU 対戦）のアダプタ
// local-net.js を表示の土台にして、自分と CPU の席を持つ「仮のルーム」を作り、CPU の手番とチャレンジを動かす。
// 通信は一切しない（オンライン用の通信にも、ブラウザの保存領域にもつながない）。ui.js から見た口は net.js と同じ。
//   subscribe / play / pass / challenge / rematch / endGame / leave（開始は start）
import { createNet as createLocalNet } from './local-net.js';
import { createGame, applyAction, normalizeSettings } from './game.js';
import {
  CPU_NAMES, CPU_TIMING, CPU_CHALLENGE_RATE, CPU_EXCHANGE_DELAY, DEFAULT_FOUL_LEVEL, normalizeFoulLevel, foulRateOf,
  chooseCpuMove, cpuWantsChallenge, pickChallenger, cpuDelay, chooseCpuGive,
} from './cpu.js';

export const NET_KIND = 'solo';
export const MIN_OPPONENTS = 1;
export const MAX_OPPONENTS = 4;
export const DEFAULT_PLAYER_NAME = 'わたし';
const HUMAN_ID = 'p1';

/** 対戦相手の人数を 1〜4 に収める */
export const clampOpponents = n => Math.max(MIN_OPPONENTS, Math.min(MAX_OPPONENTS, Math.round(Number(n)) || 2));

/** 1人用の設定画面の入力から、ゲームの設定を作る（合計人数＝相手＋自分、枚数は人数で自動） */
export function soloGameSettings({ opponents = 2, hint = 'figure', revolution = true, deckSize } = {}) {
  return normalizeSettings({ maxPlayers: clampOpponents(opponents) + 1, hint, revolution, deckSize });
}

/**
 * @param {object} [opts] テスト用の差し替え
 *   rng, setTimer(fn, ms), clearTimer(h), timing, challengeRate, firstSeat, exchangeDelay
 */
export function createSoloNet(opts = {}) {
  const rng = opts.rng ?? Math.random;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? (h => clearTimeout(h));
  const timing = { ...CPU_TIMING, ...(opts.timing || {}) };
  const challengeRate = opts.challengeRate ?? CPU_CHALLENGE_RATE;
  const exchangeDelay = opts.exchangeDelay ?? CPU_EXCHANGE_DELAY;

  const inner = createLocalNet();   // 画面に渡す view を作る係
  let room = null;
  let game = null;
  let config = null;                // { name, settings, foulRate, cpuIds }
  let timer = null;
  let token = 0;                    // 古いタイマーを無効にする
  let rolls = new Map();            // 人間の出し（playId）ごとの「CPU がチャレンジするか」の抽選結果
  const ok = (extra = {}) => ({ ok: true, ...extra });
  const ng = error => ({ ok: false, error });

  const cpuIds = () => config?.cpuIds ?? [];
  const isCpu = id => cpuIds().includes(id);
  const humanIds = () => [HUMAN_ID];

  function cancelTimer() {
    token += 1;
    if (timer !== null) { clearTimer(timer); timer = null; }
  }

  function publish() {
    inner.dev.inject(room, game, HUMAN_ID);
    schedule();
  }

  /** 次に CPU が動く必要があるなら、時間をおいて動かす */
  function schedule() {
    cancelTimer();
    if (!game || game.phase === 'finished') return;
    if (game.phase === 'exchange') {
      // カード交換：上位の CPU は、少し待ってから渡す（人間が交換の画面を読めるように）
      if (!cpuGivers().length) return;
      const my = token;
      timer = setTimer(() => { if (my === token) { timer = null; stepExchange(); } }, exchangeDelay);
      return;
    }
    const lp = game.lastPlay;
    if (lp && lp.status === 'open' && humanIds().includes(lp.by) && !rolls.has(lp.playId)) {
      rolls.set(lp.playId, cpuWantsChallenge(game, humanIds(), { rng, rate: challengeRate }));
    }
    const challenging = !!(lp && lp.status === 'open' && rolls.get(lp.playId));
    if (!challenging && !isCpu(game.turn)) return;
    const my = token;
    timer = setTimer(() => { if (my === token) { timer = null; step(); } }, cpuDelay(game, humanIds(), timing));
  }

  /** applyAction を game に反映する。失敗したら null、成功したら true */
  function apply(action) {
    const r = applyAction(game, action);
    if (r.error) return r.error;
    game = r.state;
    return null;
  }

  /** カード交換で、まだ渡していない上位の CPU の組 */
  function cpuGivers() {
    if (game?.phase !== 'exchange' || !game.exchange) return [];
    return game.exchange.pairs.filter(p => !p.done && isCpu(p.rich));
  }

  /** 上位の CPU が、いちばん弱いカードを渡す（全員済めば本番が始まる） */
  function stepExchange() {
    for (const p of cpuGivers()) {
      if (apply({ type: 'give', pid: p.rich, cardIds: chooseCpuGive(game, p.rich, p.count) }) !== null) return;
    }
    publish();
  }

  /** CPU が1回動く（チャレンジ、または手番の動き） */
  function step() {
    if (!game || game.phase === 'finished') return;
    const lp = game.lastPlay;
    if (lp && lp.status === 'open' && rolls.get(lp.playId)) {
      const by = pickChallenger(game, cpuIds());
      if (by && apply({ type: 'challenge', pid: by, playId: lp.playId }) === null) { publish(); return; }
      rolls.set(lp.playId, false);   // できなかったら、通常の動きに進む
    }
    if (isCpu(game.turn)) {
      const pid = game.turn;
      const mv = chooseCpuMove(game, pid, { rng, foulRate: config.foulRate });
      let err = mv.type === 'play'
        ? apply({ type: 'play', pid, cardIds: mv.cardIds })
        : apply({ type: 'pass', pid });
      // 動きが通らなかったとき（想定外）は、パス → 手札の先頭1枚の順に試して、止まらないようにする
      if (err !== null) err = apply({ type: 'pass', pid });
      if (err !== null) err = apply({ type: 'play', pid, cardIds: [game.hands[pid][0]] });
      if (err !== null) return;
    }
    publish();
  }

  /** prev（前のゲーム）を渡すと、同じメンバーなのでカード交換から始まる（最初の手番は前の最下位） */
  function newGame(prev = null) {
    rolls = new Map();
    game = createGame({ settings: config.settings, players: room.members, rng, firstSeat: opts.firstSeat, prev });
    room.status = 'playing';
    publish();
  }

  const api = {
    kind: NET_KIND,
    subscribe: cb => inner.subscribe(cb),

    /**
     * ゲームを始める。
     * @param {{name?:string, opponents?:number, hint?:string, revolution?:boolean, foul?:string}} cfg
     */
    async start(cfg = {}) {
      cancelTimer();
      const name = String(cfg.name ?? '').trim().slice(0, 10) || DEFAULT_PLAYER_NAME;
      const opponents = clampOpponents(cfg.opponents);
      const settings = soloGameSettings({ ...cfg, opponents });
      const cpus = CPU_NAMES.slice(0, opponents).map((n, i) => ({ id: `c${i + 1}`, name: n, cpu: true }));
      room = {
        code: 'solo', hostId: HUMAN_ID, settings, status: 'playing',
        members: [{ id: HUMAN_ID, name }, ...cpus],
      };
      config = { name, settings, foulRate: foulRateOf(normalizeFoulLevel(cfg.foul ?? DEFAULT_FOUL_LEVEL)), cpuIds: cpus.map(c => c.id) };
      newGame();
      return ok();
    },

    /** 同じ設定でもう1ゲーム */
    async rematch() {
      if (!room || !config) return ng('ゲームが始まっていません');
      cancelTimer();
      newGame(game);
      return ok();
    },

    /** 1人用では、ゲームを終えることは、そのままトップへ戻ること */
    async endGame() { return api.leave(); },

    async leave() {
      cancelTimer();
      room = null; game = null; config = null; rolls = new Map();
      return inner.leave();
    },

    async play(cardIds) { return send({ type: 'play', pid: HUMAN_ID, cardIds }); },
    async pass() { return send({ type: 'pass', pid: HUMAN_ID }); },
    async challenge(playId) { return send({ type: 'challenge', pid: HUMAN_ID, playId }); },
    /** カード交換：あなた（上位）が選んだカードを渡す */
    async give(cardIds) { return send({ type: 'give', pid: HUMAN_ID, cardIds }); },
  };
  return api;

  function send(action) {
    if (!game) return ng('ゲームが始まっていません');
    const err = apply(action);
    if (err) return ng(err);
    publish();
    return ok();
  }
}
