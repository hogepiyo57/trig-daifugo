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
import { createGame, applyAction, publicState, handOf, normalizeSettings } from './game.js';

export const NET_KIND = 'local';

export function createNet() {
  let room = null;
  let game = null;       // 進行役の全状態（ローカルではこのブラウザが持つ）
  let me = null;
  let idSeq = 0;
  const listeners = new Set();

  const newId = () => `p${++idSeq}`;
  const view = () => ({
    room: room ? { code: room.code, hostId: room.hostId, settings: room.settings, members: room.members.slice(), status: room.status } : null,
    me,
    pub: game ? publicState(game) : null,
    hand: game && me ? handOf(game, me) : [],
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
      if (!room) game = null;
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

    async rematch() {
      if (!room) return ng('ルームがありません');
      game = createGame({ settings: room.settings, players: room.members });
      room.status = 'playing';
      emit();
      return ok();
    },

    async play(cardIds) { return send({ type: 'play', pid: me, cardIds }); },
    async pass() { return send({ type: 'pass', pid: me }); },
    async challenge(playId) { return send({ type: 'challenge', pid: me, playId }); },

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
      /** デモ表示用: 任意の状態を流し込む */
      inject(r, g, myId) { room = r; game = g; me = myId; emit(); },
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
