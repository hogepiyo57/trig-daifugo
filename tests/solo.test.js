// 三角比大富豪 — 1人用（js/solo-net.js）のテスト
// タイマーは差し替えて、手で1つずつ進める（待ち時間なし・乱数は固定）。通信にはつながない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canChallenge, normalizeSettings } from '../js/game.js';
import { chooseCpuMove, CPU_NAMES } from '../js/cpu.js';
import { createSoloNet, soloGameSettings, clampOpponents } from '../js/solo-net.js';

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** 手で進めるタイマーつきの1人用アダプタ。forced に数を入れると、乱数をその値に固定する */
function env(opts = {}) {
  const queue = [];
  const base = mulberry32(opts.seed ?? 1);
  const state = { forced: null };
  const rng = () => (state.forced !== null ? state.forced : base());
  const net = createSoloNet({
    rng,
    setTimer: (fn, ms) => { const h = { fn, ms }; queue.push(h); return h; },
    clearTimer: h => { const i = queue.indexOf(h); if (i >= 0) queue.splice(i, 1); },
    ...opts.net,
  });
  const e = { net, queue, state, view: null };
  net.subscribe(v => { e.view = v; });
  /** 待っているタイマーを1つ動かす */
  e.pump = () => { assert.ok(queue.length > 0, 'タイマーが無い（止まっている）'); queue.shift().fn(); };
  return e;
}

/** 人間（p1）の動き：出せる組のうち、いちばん弱いものを出す。無ければパス */
async function humanMove(e) {
  const { pub, hand } = e.view;
  const pseudo = { phase: pub.phase, hands: { p1: hand.map(c => c.id) }, field: pub.field, revolution: pub.revolution };
  const mv = chooseCpuMove(pseudo, 'p1', { foulRate: 0 });
  const r = mv.type === 'play' ? await e.net.play(mv.cardIds) : await e.net.pass();
  assert.equal(r.ok, true, r.error);
}

/** 1ゲームを最後まで進める。challengeAlways なら、CPU の出しが出るたびにチャレンジを押す */
async function playToEnd(e, { challengeAlways = false } = {}) {
  let guard = 0;
  while (e.view.pub.phase !== 'finished') {
    assert.ok(++guard < 20000, '終わらない（ハング）');
    const { pub } = e.view;
    if (pub.phase === 'exchange') {
      // カード交換：あなたが上位でまだ渡していなければ、手札の先頭から渡す。ほかは CPU のタイマーを進める
      const mine = pub.exchange.pairs.find(p => p.rich === 'p1' && !p.done);
      if (mine) {
        const r = await e.net.give(e.view.hand.slice(0, mine.count).map(c => c.id));
        assert.equal(r.ok, true, r.error);
      } else e.pump();
      continue;
    }
    if (challengeAlways && canChallenge(pub, 'p1')) {
      await e.net.challenge(pub.lastPlay.playId);
      continue;
    }
    if (pub.turn === 'p1') await humanMove(e);
    else e.pump();
  }
  return e.view;
}

test('設定画面の人数 1〜4 が、合計人数と枚数に反映される', () => {
  const expected = { 1: [2, 27], 2: [3, 27], 3: [4, 54], 4: [5, 54] };
  for (const [opp, [total, deck]] of Object.entries(expected)) {
    const s = soloGameSettings({ opponents: Number(opp) });
    assert.equal(s.maxPlayers, total, `${opp}人 → 合計${total}人`);
    assert.equal(s.deckSize, deck, `${opp}人 → ${deck}枚`);
  }
  assert.deepEqual(soloGameSettings({ opponents: 2, hint: 'value', revolution: false }),
    normalizeSettings({ maxPlayers: 3, hint: 'value', revolution: false }));
  assert.ok(!('zeroCut' in soloGameSettings({ opponents: 2, zeroCut: true })), '古い zeroCut は無視する');
  assert.equal(soloGameSettings().hint, 'figure', 'ヒントの既定は図');
  assert.equal(clampOpponents(0), 2, '数でないときは既定の2人');
  assert.equal(clampOpponents(9), 4);
  assert.equal(clampOpponents(-3), 1);
  assert.equal(clampOpponents('3'), 3);
});

test('start：自分と CPU の席ができ、人数ぶんの枚数が配られる（相手1〜4人）', async () => {
  for (const opp of [1, 2, 3, 4]) {
    const e = env();
    assert.deepEqual(await e.net.start({ name: 'なかむら', opponents: opp }), { ok: true });
    const { room, pub, hand, me } = e.view;
    assert.equal(me, 'p1');
    assert.equal(room.members.length, opp + 1);
    assert.equal(room.hostId, 'p1');
    assert.equal(room.members[0].name, 'なかむら');
    assert.deepEqual(room.members.slice(1).map(m => m.name), CPU_NAMES.slice(0, opp));
    assert.ok(room.members.slice(1).every(m => m.cpu === true));
    assert.ok(!room.members[0].cpu);
    assert.equal(pub.seats.length, opp + 1);
    const deck = opp <= 2 ? 27 : 54;
    assert.equal(Object.values(pub.handCounts).reduce((a, b) => a + b, 0), deck);
    assert.equal(hand.length, pub.handCounts.p1);
    assert.equal(e.net.kind, 'solo');
  }
  const e = env();
  await e.net.start({ name: '   ', opponents: 1 });
  assert.equal(e.view.room.members[0].name, 'わたし', '空のニックネームは「わたし」');
});

test('通信しない：solo-net.js と cpu.js は Firebase・fetch・保存領域に触れず、読み込むのも自分のロジックだけ', () => {
  for (const f of ['solo-net.js', 'cpu.js']) {
    const src = readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');
    const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1]);
    for (const i of imports) assert.ok(['./local-net.js', './game.js', './cpu.js', './cards.js', './rules.js'].includes(i), `${f} が ${i} を読み込んでいる`);
    for (const bad of [/firebase/i, /\bfetch\s*\(/, /localStorage/, /sessionStorage/, /WebSocket/, /XMLHttpRequest/, /document\./, /window\./]) {
      assert.ok(!bad.test(src), `${f} に ${bad} がある`);
    }
  }
});

test('2〜5人で、人間役も自動で出して、1ゲームが最後まで終わる（反則なし／よく）', async () => {
  for (const opp of [1, 2, 3, 4]) {
    for (const foul of ['none', 'often']) {
      for (const seed of [1, 2, 3]) {
        const e = env({ seed });
        await e.net.start({ name: 'あ', opponents: opp, foul });
        const v = await playToEnd(e);
        assert.equal(v.pub.phase, 'finished');
        assert.equal(v.pub.standings.length, opp + 1, `${opp + 1}人全員に順位がつく`);
        assert.equal(new Set(v.pub.standings.map(s => s.id)).size, opp + 1);
        assert.equal(e.queue.length, 0, '終わったら、待っているタイマーは無い');
      }
    }
  }
});

test('反則の確率を最大（乱数 0 ＝ CPU がいつも反則を選ぶ）にして通しても、例外やハングが起きない', async () => {
  for (const opp of [1, 2, 4]) {
    const e = env({ seed: 5 });
    await e.net.start({ name: 'あ', opponents: opp, foul: 'often' });
    e.state.forced = 0;   // 出せる反則が無いときだけ正当な出しになる。人間役はチャレンジしない
    const v = await playToEnd(e);
    assert.equal(v.pub.phase, 'finished');
    assert.equal(v.pub.standings.length, opp + 1);
    assert.ok(v.pub.missedFouls.length > 0, '見逃された反則が残る');
  }
});

test('人間役が毎回チャレンジを押しても、最後まで終わる', async () => {
  for (const seed of [11, 12, 13]) {
    const e = env({ seed });
    await e.net.start({ name: 'あ', opponents: 3, foul: 'often' });
    const v = await playToEnd(e, { challengeAlways: true });
    assert.equal(v.pub.phase, 'finished');
  }
});

test('CPU の反則をチャレンジすると、手札に戻って公開カードになる。次の CPU は約3秒遅れて動く', async () => {
  const e = env({ seed: 3, net: { firstSeat: 1 } });   // コンピュータ1 が先手
  await e.net.start({ name: 'あ', opponents: 2, foul: 'often' });
  assert.equal(e.view.pub.turn, 'c1');
  assert.equal(e.queue.length, 1);
  assert.equal(e.queue[0].ms, 1000, 'ふつうの手番は約1秒');
  const before = e.view.pub.handCounts.c1;
  e.state.forced = 0;      // この1回は必ず反則を選ぶ
  e.pump();
  e.state.forced = null;
  const lp = e.view.pub.lastPlay;
  assert.equal(lp.by, 'c1');
  assert.equal(e.view.pub.turn, 'c2');
  assert.equal(e.queue.length, 1);
  assert.equal(e.queue[0].ms, 3000, 'CPU が出したあとは、人間が気づけるよう約3秒');
  assert.equal(canChallenge(e.view.pub, 'p1'), true);
  assert.equal(e.view.pub.handCounts.c1, before - lp.cardIds.length);

  const r = await e.net.challenge(lp.playId);
  assert.equal(r.ok, true);
  const { pub } = e.view;
  assert.equal(pub.event.success, true, 'チャレンジ成功');
  assert.equal(pub.event.challenger, 'p1');
  assert.equal(pub.handCounts.c1, before, '手札に戻る');
  for (const id of lp.cardIds) assert.ok(pub.revealed.c1.includes(id), `${id} が公開カードになる`);
  assert.equal(pub.turn, 'c1', '反則した CPU の手番に戻る');
  assert.equal(pub.field, null);
});

test('CPU の反則に気づかずに次の人が出すと、結果画面の「見逃された反則」に載る', async () => {
  const e2 = env({ seed: 3, net: { firstSeat: 1 } });
  await e2.net.start({ name: 'あ', opponents: 1, foul: 'often' });
  e2.state.forced = 0;
  e2.pump();            // CPU が反則を出す
  e2.state.forced = null;
  assert.equal(e2.view.pub.turn, 'p1');
  const mv = chooseCpuMove({ phase: 'playing', hands: { p1: e2.view.hand.map(c => c.id) }, field: e2.view.pub.field, revolution: e2.view.pub.revolution }, 'p1', { foulRate: 0 });
  if (mv.type === 'play') await e2.net.play(mv.cardIds); else await e2.net.pass();
  const v = await playToEnd(e2);
  assert.ok(v.pub.missedFouls.length >= 1, '見逃された反則が記録される');
  const f = v.pub.missedFouls.find(x => x.by === 'c1');
  assert.ok(f && f.reasonText && f.cardIds.length >= 1);
});

test('人間の反則に、CPU がチャレンジを返す（70% の内側）。約1.5秒あとに動く', async () => {
  const e = env({ seed: 4, net: { firstSeat: 0 } });   // 人間が先手
  await e.net.start({ name: 'あ', opponents: 2, foul: 'none' });
  assert.equal(e.view.pub.turn, 'p1');
  assert.equal(e.queue.length, 0, '人間の手番では、CPU のタイマーは動かない');
  // 値のちがう2枚を出す（反則）
  const hand = e.view.hand;
  const a = hand.find(c => !c.joker), b = hand.find(c => !c.joker && c.rank !== a.rank);   // 手札は配られた順（ジョーカーが先頭のこともある）
  e.state.forced = 0;    // 抽選：70% の内側
  assert.equal((await e.net.play([a.id, b.id])).ok, true);
  e.state.forced = null;
  assert.equal(e.queue.length, 1);
  assert.equal(e.queue[0].ms, 1500, '人間が出した直後は約1.5秒');
  e.pump();
  const { pub } = e.view;
  assert.equal(pub.event.success, true);
  assert.equal(pub.event.challenger, 'c1');
  assert.equal(pub.event.by, 'p1');
  assert.ok(pub.revealed.p1.includes(a.id) && pub.revealed.p1.includes(b.id), '人間の手札に戻って公開カードになる');
  assert.equal(pub.turn, 'p1');
  assert.equal(e.view.hand.length, hand.length);
});

test('人間の反則でも、70% の外側ならチャレンジされず、CPU は普通に動く', async () => {
  const e = env({ seed: 4, net: { firstSeat: 0 } });
  await e.net.start({ name: 'あ', opponents: 2, foul: 'none' });
  const hand = e.view.hand;
  const a = hand.find(c => !c.joker), b = hand.find(c => !c.joker && c.rank !== a.rank);   // 手札は配られた順（ジョーカーが先頭のこともある）
  e.state.forced = 0.9;
  await e.net.play([a.id, b.id]);
  e.pump();
  assert.equal(e.view.pub.event, null, 'チャレンジされていない');
  assert.notEqual(e.view.pub.turn, 'c1', 'CPU の手番が済んだ（出したか、出せずにパスした）');
});

test('人間の反則でない出しには、CPU はチャレンジしない', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const e = env({ seed, net: { firstSeat: 0 } });
    await e.net.start({ name: 'あ', opponents: 2, foul: 'none' });
    e.state.forced = 0;   // 反則なら必ずチャレンジする乱数
    await humanMove(e);
    e.pump();
    assert.equal(e.view.pub.event, null, `seed ${seed}: 反則でない出しにチャレンジしている`);
  }
});

test('「もう一度」は同じ設定でもう1ゲーム、leave はトップへ（待機室は無い）', async () => {
  const e = env({ seed: 8 });
  await e.net.start({ name: 'あ', opponents: 3, foul: 'none', hint: 'value' });
  const settings = e.view.room.settings;
  await playToEnd(e);
  assert.equal((await e.net.rematch()).ok, true);
  assert.equal(e.view.pub.phase, 'exchange', '2ゲーム目はカード交換から');
  assert.deepEqual(e.view.room.settings, settings);
  assert.equal(e.view.room.members.length, 4);
  assert.equal(e.view.pub.finished.length, 0);
  assert.equal(e.view.pub.event, null);
  assert.equal(e.view.room.status, 'playing');
  await playToEnd(e);

  assert.equal((await e.net.rematch()).ok, true);
  assert.ok(e.queue.length <= 1);
  assert.equal((await e.net.endGame()).ok, true, '1人用のゲーム終了は、そのままトップへ');
  assert.equal(e.view.room, null);
  assert.equal(e.view.pub, null);
  assert.equal(e.queue.length, 0, 'やめたら CPU のタイマーは止まる');
  assert.equal((await e.net.rematch()).ok, false);
  assert.equal((await e.net.play(['s1-sin30'])).ok, false);
});

test('leave：途中でやめても、あとから CPU が動いたりしない', async () => {
  const e = env({ seed: 9, net: { firstSeat: 1 } });
  await e.net.start({ name: 'あ', opponents: 2 });
  assert.equal(e.queue.length, 1);
  await e.net.leave();
  assert.equal(e.queue.length, 0);
  assert.equal(e.view.room, null);
});

// ---------- カード交換（2ゲーム目から） ----------
test('カード交換：2〜5人で、2ゲーム目・3ゲーム目も交換を含めて最後まで終わる（反則なし／よく）', async () => {
  for (const opp of [1, 2, 3, 4]) {
    for (const foul of ['none', 'often']) {
      const e = env({ seed: 20 + opp });
      await e.net.start({ name: 'あ', opponents: opp, foul });
      let v = await playToEnd(e);
      for (let round = 2; round <= 3; round++) {
        const loser = v.pub.finished[v.pub.finished.length - 1];
        assert.equal((await e.net.rematch()).ok, true);
        assert.equal(e.view.pub.phase, 'exchange');
        assert.equal(Object.values(e.view.pub.handCounts).reduce((a, b) => a + b, 0), opp + 1 <= 3 ? 27 : 54);
        // 交換を済ませる（あなたが上位なら手札の先頭から渡す。CPU はタイマーで渡す）
        for (let guard = 0; e.view.pub.phase === 'exchange'; guard++) {
          assert.ok(guard < 20, '交換が終わらない');
          const mine = e.view.pub.exchange.pairs.find(p => p.rich === 'p1' && !p.done);
          if (mine) assert.equal((await e.net.give(e.view.hand.slice(0, mine.count).map(c => c.id))).ok, true);
          else e.pump();
        }
        assert.equal(e.view.pub.turn, loser, '最初の手番は前の最下位');
        assert.equal(e.view.pub.revolution, false);
        v = await playToEnd(e);
        assert.equal(v.pub.standings.length, opp + 1);
      }
    }
  }
});

/** 4人で1ゲーム終えて「もう一度」。あなた（p1）の順位が place（1始まり）になる種を探す */
async function exchangeAs(place) {
  for (let seed = 1; seed < 200; seed++) {
    const e = env({ seed });
    await e.net.start({ name: 'あ', opponents: 3, foul: 'none' });
    const v = await playToEnd(e);
    if (v.pub.finished.indexOf('p1') !== place - 1) continue;
    const prev = v.pub.finished.slice();
    await e.net.rematch();
    return { e, prev };
  }
  throw new Error('種が見つからない');
}

test('カード交換：あなたが1位なら、2枚もらい、手札から2枚選んで渡す。CPU 同士の組は CPU が自動で渡す', async () => {
  const { e, prev } = await exchangeAs(1);
  const { pub, hand, exchange } = e.view;
  assert.deepEqual(pub.exchange.pairs.map(p => [p.rich, p.poor, p.count]), [['p1', prev[3], 2], [prev[1], prev[2], 1]]);
  assert.equal(exchange.got.length, 2, 'もらったカード（自分にだけ見える）');
  assert.deepEqual(hand.slice(-2).map(c => c.id), exchange.got, 'もらったカードは手札の右端');
  assert.equal(e.queue.length, 1, 'CPU 同士の組のタイマー');
  // 枚数違いは断られる
  assert.equal((await e.net.give([hand[0].id])).ok, false);
  // CPU 同士の組が先に済む
  e.pump();
  assert.equal(e.view.pub.exchange.pairs[1].done, true);
  assert.equal(e.view.pub.phase, 'exchange', 'あなたが渡すまで始まらない（時間切れはない）');
  assert.equal(e.queue.length, 0);
  // もらったカードをそのまま返すこともできる
  assert.equal((await e.net.give(exchange.got)).ok, true);
  assert.equal(e.view.pub.phase, 'playing');
  assert.equal(e.view.pub.turn, prev[3]);
  assert.equal(e.view.exchange, null);
});

test('カード交換：あなたが最下位なら、強いカード2枚が自動で取られ、CPU が弱いカード2枚を渡すと本番へ', async () => {
  const { e, prev } = await exchangeAs(4);
  const { pub, exchange, hand } = e.view;
  const pair = pub.exchange.pairs[0];
  assert.deepEqual([pair.rich, pair.poor, pair.count], [prev[0], 'p1', 2]);
  assert.equal(exchange.gave.length, 2, '取られたカード（自分にだけ見える）');
  assert.equal(exchange.got.length, 0);
  assert.ok(hand.every(c => !exchange.gave.includes(c.id)));
  assert.equal((await e.net.give([hand[0].id, hand[1].id])).ok, false, '下位の人は渡せない');
  assert.equal(e.queue.length, 1);
  assert.equal(e.queue[0].ms, 2500, 'CPU は少し待ってから渡す');
  e.pump();
  const v = e.view;
  assert.equal(v.pub.phase, 'playing');
  assert.equal(v.pub.turn, 'p1', '前の最下位（あなた）から');
  assert.equal(v.hand.length, hand.length + 2);
  assert.equal(Object.values(v.pub.handCounts).reduce((a, b) => a + b, 0), 54, '合計は配った枚数のまま');
  assert.equal(v.pub.handCounts.p1, hand.length + 2, '交換で減った2枚が戻る（もらったカードは手札の右端）');
});
