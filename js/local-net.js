// 三角比大富豪 — 通信なしのローカル用アダプタ
// 1つのブラウザで2〜5人を「プレイヤーの切り替え」で順に操作する開発・練習用。
// 手順4でこのファイルを net.js（Firebase版）に差し替える。公開するAPIは同じ形にする。
//
// subscribe(cb) で受け取る view:
//   { room, me, pub, hand }
//   room: { code, hostId, settings, members:[{id,name}], status:'waiting'|'playing' } | null
//   me:   いま操作している自分のID
//   pub:  ゲームの公開状態（publicState）。待機中は null
//   hand: 自分の手札（本人分だけ）
//   exchange: カード交換の場面で、自分がもらった・渡したカードのID { got, gave }（当人だけ）。ほかは null
import { createGame, applyAction, publicState, handOf, normalizeSettings, privateExchange } from './game.js';

export const NET_KIND = 'local';
/** ホストの接続が切れてから、ほかの参加者がルームを削除できるようになるまでの時間（net.js と同じ） */
export const HOST_ABSENT_MS = 60000;

export function createNet() {
  let room = null;
  let game = null;       // 進行役の全状態（ローカルではこのブラウザが持つ）
  let me = null;
  let idSeq = 0;
  let hostOffAt = null;  // （開発用）ホストを切断状態にした時刻。null なら接続中
  let clockSkew = 0;     // （開発用）時計を進めた分（ms）
  const listeners = new Set();

  const newId = () => `p${++idSeq}`;
  const nowMs = () => Date.now() + clockSkew;
  /** 開発用の切断スイッチを反映した参加者の一覧（ホストを切断状態にできる） */
  const membersView = () => room.members.map(m => (m.id === room.hostId && hostOffAt !== null
    ? { ...m, connected: false, disconnectedAt: hostOffAt } : m));
  const view = () => ({
    room: room ? { code: room.code, hostId: room.hostId, settings: room.settings, members: membersView(), status: room.status } : null,
    me,
    pub: game ? publicState(game) : null,
    hand: game && me ? handOf(game, me) : [],
    exchange: game && me ? privateExchange(game, me) : null,
  });
  const emit = () => { const v = view(); listeners.forEach(cb => cb(v)); };
  const ok = (extra = {}) => ({ ok: true, ...extra });
  const ng = error => ({ ok: false, error });

  function makeCode() {
    return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  }

  const api = {
    kind: NET_KIND,
    subscribe(cb) { listeners.add(cb); cb(view()); return () => listeners.delete(cb); },

    async createRoom(settings, name) {
      const id = newId();
      room = { code: makeCode(), hostId: id, settings: normalizeSettings(settings), members: [{ id, name: name || 'ホスト' }], status: 'waiting' };
      game = null;
      hostOffAt = null;
      me = id;
      emit();
      return ok({ code: room.code, myId: id });
    },

    async joinRoom(code, name) {
      if (!room || room.code !== code) return ng('そのルームは見つかりません（ローカル版では、このブラウザで作ったルームだけに入れます）');
      if (room.status !== 'waiting') return ng('ゲームが始まっています');
      if (room.members.length >= room.settings.maxPlayers) return ng('満員です');
      const nm = (name || '').trim();
      if (!nm) return ng('ニックネームを入れてください');
      if (room.members.some(m => m.name === nm)) return ng('同じニックネームの人がいます');
      const id = newId();
      room.members.push({ id, name: nm });
      me = id;
      emit();
      return ok({ myId: id });
    },

    async leave() {
      if (room && me) {
        if (room.status === 'waiting') {
          room.members = room.members.filter(m => m.id !== me);
          if (me === room.hostId || room.members.length === 0) room = null;
        } else {
          room = null; game = null;
        }
      }
      if (!room) { game = null; hostOffAt = null; }
      me = room ? room.members[0]?.id ?? null : null;
      emit();
      return ok();
    },

    async startGame() {
      if (!room) return ng('ルームがありません');
      if (me !== room.hostId) return ng('開始できるのはホストだけです');
      if (room.members.length < 2) return ng('2人以上で開始できます');
      game = createGame({ settings: room.settings, players: room.members });
      room.status = 'playing';
      emit();
      return ok();
    },

    /** もう一度：同じメンバーなら、前のゲームの順位でカード交換から始める */
    async rematch() {
      if (!room) return ng('ルームがありません');
      game = createGame({ settings: room.settings, players: room.members, prev: game });
      room.status = 'playing';
      emit();
      return ok();
    },

    /** （ホストだけ）ゲームを途中で打ち切り、全員を待機室に戻す */
    async endGame() {
      if (!room) return ng('ルームがありません');
      if (me !== room.hostId) return ng('ゲームを終了できるのはホストだけです');
      if (room.status !== 'playing') return ng('ゲーム中ではありません');
      game = null;
      room.status = 'waiting';
      emit();
      return ok();
    },

    /** ホスト不在の状態（net.js と同じ形）。ローカルでは開発用のスイッチでホストを切断状態にしたときだけ */
    hostStatus() {
      if (!room || me === room.hostId || hostOffAt === null) return { gone: false, since: null, canDelete: false };
      return { gone: true, since: hostOffAt, canDelete: nowMs() - hostOffAt >= HOST_ABSENT_MS };
    },

    /** （ホスト以外）ホストが60秒以上いないルームを削除して、トップに戻る */
    async closeAbandoned() {
      const st = api.hostStatus();
      if (!st.gone) return ng('ホストはつながっています');
      if (!st.canDelete) return ng('ホストが戻るのを、もう少し待ってください');
      room = null; game = null; me = null; hostOffAt = null;
      emit();
      return ok();
    },

    async play(cardIds) { return send({ type: 'play', pid: me, cardIds }); },
    async pass() { return send({ type: 'pass', pid: me }); },
    async challenge(playId) { return send({ type: 'challenge', pid: me, playId }); },
    /** カード交換：選んだカードを渡す */
    async give(cardIds) { return send({ type: 'give', pid: me, cardIds }); },

    // ---- ローカル版だけの開発用機能 ----
    dev: {
      /** 仮の参加者を追加（待機室で人数をそろえる） */
      addDummy() {
        if (!room || room.status !== 'waiting') return ng('待機中のルームがありません');
        if (room.members.length >= room.settings.maxPlayers) return ng('満員です');
        const names = ['あおい', 'はると', 'ゆい', 'そうた', 'めい', 'りく'];
        const nm = names.find(n => !room.members.some(m => m.name === n)) ?? `参加者${room.members.length + 1}`;
        room.members.push({ id: newId(), name: nm });
        emit();
        return ok();
      },
      /** 操作するプレイヤーを切り替える */
      switchTo(pid) {
        if (!room?.members.some(m => m.id === pid)) return ng('その参加者はいません');
        me = pid;
        emit();
        return ok();
      },
      members: () => room?.members.slice() ?? [],
      /** ホストの切断／復帰を再現する（切断すると、ほかの参加者の画面にホスト不在の表示が出る） */
      setHostOffline(off) {
        if (!room) return ng('ルームがありません');
        hostOffAt = off ? (hostOffAt ?? nowMs()) : null;
        emit();
        return ok();
      },
      /** 時計を進める（ホスト不在の60秒待ちを飛ばす） */
      advanceClock(ms) { clockSkew += Number(ms) || 0; emit(); return ok(); },
      /** デモ表示用: 任意の状態を流し込む */
      inject(r, g, myId) { room = r; game = g; me = myId; hostOffAt = null; emit(); },
    },
  };

  function send(action) {
    if (!game) return ng('ゲームが始まっていません');
    const r = applyAction(game, action);
    if (r.error) return ng(r.error);
    game = r.state;
    emit();
    return ok();
  }

  return api;
}
