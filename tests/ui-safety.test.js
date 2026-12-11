// 三角比大富豪 — 画面の安全性のテスト（jsdom は使わない）
// 1. js/safe-view.js の関数に、悪意のある値（ホストが pub に細工した値など）を通しても、
//    HTML のタグや属性として働く文字が残らないこと。
// 2. js/ui.js のテンプレート文字列の ${…} を全部取り出し、どれも
//    「esc() / num() を通している」「決まった文字列しか返さない」「点検済み」のどれかであること。
//    新しく ${…} を足すとこのテストが失敗するので、点検して下の一覧に足す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { esc, num, arr, obj, safeCard, safeCards, explainTexOf, isValueTex, texInlineSafe } from '../js/safe-view.js';
import { templateExprs, normalizeExpr } from './template-scan.js';

const EVIL = [
  '<img src=x onerror=alert(1)>',
  '"><script>alert(1)</script>',
  "' onmouseover='alert(1)",
  '<svg/onload=alert(1)>',
  '&lt;script&gt;',
  'javascript:alert(1)',
  '</textarea><iframe src=//evil>',
];
const noMarkup = s => assert.ok(!/[<>"']/.test(s), `タグ・属性の文字が残っている: ${s}`);

test('esc：<>"\'& をすべて文字にする（属性値の中でも抜け出せない）', () => {
  for (const s of EVIL) noMarkup(esc(s));
  assert.equal(esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc({ toString: () => '<b>' }), '&lt;b&gt;');
});

test('num：数でないもの・NaN・Infinity は 0', () => {
  assert.equal(num(3), 3);
  assert.equal(num('12'), 12);
  assert.equal(num('3<img src=x onerror=alert(1)>'), 0);
  assert.equal(num(NaN), 0);
  assert.equal(num(Infinity), 0);
  assert.equal(num(undefined), 0);
  assert.equal(num({}), 0);
  assert.equal(num([]), 0, '空配列は 0');
  assert.equal(num(['<b>']), 0);
  for (const s of EVIL) assert.equal(num(s), 0);
});

test('arr / obj：形が違えば空にする', () => {
  assert.deepEqual(arr('<img>'), []);
  assert.deepEqual(arr(null), []);
  assert.deepEqual(arr([1]), [1]);
  assert.deepEqual(obj('<img>'), {});
  assert.deepEqual(obj([1]), {});
  assert.deepEqual(obj({ a: 1 }), { a: 1 });
});

test('safeCards：決まった形のカードIDだけを通す（細工したIDは捨てる）', () => {
  const ids = ['s1-sin30', 'J1', 's2-cos120', ...EVIL, 's1-sin999', 's1-sec30', 123, null, { id: 's1-sin30' }, 's1-sin30"><b>', 'S1-SIN30'];
  assert.deepEqual(safeCards(ids).map(c => c.id), ['s1-sin30', 'J1', 's2-cos120']);
  assert.deepEqual(safeCards('<img src=x onerror=alert(1)>'), []);
  assert.deepEqual(safeCards(undefined), []);
  assert.equal(safeCard('s1-tan90'), null, 'tan90 はジョーカーIDだけ');
  for (const c of safeCards(ids)) noMarkup(`${c.id}${c.func}${c.angle}`);
});

test('explainTexOf：式はカードIDから作り直す（ネットの TeX は使わない）', () => {
  assert.deepEqual(explainTexOf(['s1-sin30', 'J1']), ['\\mathrm{sin}30^\\circ = \\frac{1}{2}', '\\mathrm{tan}90^\\circ\\ \\text{（ジョーカー）}']);
  assert.deepEqual(explainTexOf(['\\href{javascript:alert(1)}{x}', '<img>']), []);
});

test('texInlineSafe：$…$ は値の形だけ TeX にし、それ以外は文字として出す', () => {
  const calls = [];
  const fakeTex = s => { calls.push(s); return `[TEX:${s}]`; };
  // ふつうの補足説明（rules.js の describeDetail が作る形）
  const ok = texInlineSafe('場は $-\\frac{\\sqrt{3}}{2}$、出した値は $\\frac{1}{2}$ です。', fakeTex);
  assert.equal(ok, '場は [TEX:-\\frac{\\sqrt{3}}{2}]、出した値は [TEX:\\frac{1}{2}] です。');
  for (const v of ['0', '1', '-1', '\\sqrt{3}', '-\\sqrt{3}', '\\frac{\\sqrt{2}}{2}', '\\frac{\\sqrt{3}}{3}', '-\\frac{1}{2}']) assert.ok(isValueTex(v), v);
  // 細工した TeX は KaTeX に渡らない
  calls.length = 0;
  const bad = [
    '$\\href{javascript:alert(1)}{x}$',
    '$\\url{javascript:alert(1)}$',
    '$\\htmlClass{x}{y}$',
    '$<img src=x onerror=alert(1)>$',
    '$\\frac{1}{2}\\def\\x{y}$',
    '$\\color{red}{1}$',
  ];
  for (const s of bad) {
    const out = texInlineSafe(`場は ${s} です <script>alert(1)</script>`, fakeTex);
    noMarkup(out);
  }
  assert.deepEqual(calls, [], 'どれも TeX にしない');
  assert.equal(texInlineSafe(null, fakeTex), '');
  assert.equal(texInlineSafe({ a: '<b>' }, fakeTex), '[object Object]');
});

// ---------- ui.js の点検 ----------
const uiSrc = readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8');

/** 1つの関数呼び出しだけでできた式か（例 esc(a.b)。esc(a) + b のようなものは false） */
function isSingleCall(expr, names) {
  const m = /^([A-Za-z_$][\w$]*)\(/.exec(expr);
  if (!m || !names.includes(m[1])) return false;
  let depth = 0;
  for (let i = m[0].length - 1; i < expr.length; i++) {
    if (expr[i] === '(') depth++;
    else if (expr[i] === ')') { depth--; if (depth === 0) return i === expr.length - 1; }
  }
  return false;
}
const LIT = String.raw`(?:'[^']*'|\`…\`)`;
/** 条件 ? 決まった文字列 : 決まった文字列（中のテンプレートは別に点検される） */
const isLiteralTernary = e => new RegExp(String.raw`^[^?\`]+\? ${LIT} : ${LIT}$`).test(e);

// esc / num を通さない式のうち、点検して安全と確かめたもの（理由つき）
const REVIEWED = {
  // ---- 単位円の SVG：カードIDから作った角度の計算結果（数）か、決まった値 ----
  'plain ? 0.06 : 0.05': '決まった数',
  ty: '数（Math.tan の結果を範囲内に丸めたもの）',
  "strong('tan')": '数', "strong('cos')": '数', "strong('sin')": '数',
  x: '数', y: '数', r: '数（0.3）', large: '数（0/1）',
  'r * Math.cos(t)': '数', '-r * Math.sin(t)': '数',
  // ---- カード：safeCard / safeCards / 自分の手札（形を確かめたカードID）から作ったもの ----
  "c.joker ? '自由' : tex(valueTex(cardValue(c)))": 'カードの値から作った TeX',
  'tex(cardTex(c))': 'カードから作った TeX',
  val: '上の値の表示',
  "rv.length ? rv.map(c => cardHtml(c, { revealed: true })).join('') : '<span class=\"empty-msg\">公開カードはありません</span>'": 'safeCards を通したカード',
  "safeCards(pub.field.cardIds).map(c => cardHtml(c, { showValue: st.hint === 'value' })).join('')": 'safeCards を通したカード（ヒント「値」のときだけ値も出す。値は cardHtml の中で tex(valueTex(cardValue(c))) に作り直す）',
  "safeCards(lp.cardIds).map(c => cardHtml(c, { showValue: st.hint === 'value' })).join('')": '同上（場が流れた直後の、薄く出すカード）',
  handHtml: '自分の手札（net.js で safeCard を通したID）',
  "unitCircleSvg(null, { plain: true }).replace('<svg ', '<svg class=\"bg-circle\" ')": '決まった SVG',
  'unitCircleSvg(c)': 'safeCard を通したカードの SVG',
  // ---- 設定画面・参加画面：このアプリの決まった選択肢 ----
  key: '決まったキー名', v: '決まった選択肢の値', label: '決まった表示名', 'extraFn(v)': '決まった文字列',
  "options.map(([v, label]) => `…`).join('')": '決まった選択肢',
  "segHtml('maxPlayers', [[2, '2人'], [3, '3人'], [4, '4人'], [5, '5人']], s.maxPlayers)": '決まった選択肢',
  "segHtml('deckSize', [[27, '27枚'], [54, '54枚']], s.deckSize, v => v === 54 && s.maxPlayers <= 3, v => (v === rec ? '<span class=\"tag-rec\">おすすめ</span>' : ''))": '決まった選択肢',
  "segHtml('hint', [['none', 'なし'], ['figure', '図'], ['value', '値']], s.hint)": '決まった選択肢',
  "segHtml('revolution', [[true, 'オン'], [false, 'オフ']], s.revolution)": '決まった選択肢',
  // ---- 1人用の設定画面・表示：このアプリの決まった選択肢と、決まった文字列 ----
  act: 'segHtml の data-act（呼び出し側が決めた操作名 "set" か "set-solo"）',
  "sg('opponents', [[1, '1人'], [2, '2人'], [3, '3人'], [4, '4人']], so.opponents)": '決まった選択肢',
  "segHtml('deckSize', [[27, '27枚'], [54, '54枚']], deck, v => v === 54 && total <= 3, v => (v === recommendedDeck(total) ? '<span class=\"tag-rec\">おすすめ</span>' : ''), 'set-solo')": '決まった選択肢（枚数は27か54）',
  "sg('hint', [['none', 'なし'], ['figure', '図'], ['value', '値']], so.hint)": '決まった選択肢',
  "sg('revolution', [[true, 'オン'], [false, 'オフ']], so.revolution)": '決まった選択肢',
  "sg('foul', FOUL_OPTIONS, so.foul)": 'cpu.js の決まった選択肢（なし／ときどき／よく）',
  'cpuTag(id)': '決まった HTML か空（members の cpu が true のときだけ「CPU」）',
  'endLabel()': '「やめる」か「ゲームを終了する」',
  'leaveLabel()': '「トップへ戻る」か「退室」',
  i: '数（0〜3）', "[0, 1, 2, 3].map(i => `…`).join('')": '決まった入力欄',
  // ---- 決まった文字列を返す小さな関数 ----
  'onoff(s.revolution)': '「オン」「オフ」',
  'offlineTag(m.id)': '決まった HTML か空', 'offlineTag(id)': '決まった HTML か空',
  // ---- 中身を esc / num で作った HTML をつなぐだけの変数・関数 ----
  'summaryText(r.settings)': '中で num / esc を通す',
  opts: 'devBar の選択肢（esc 済み）', turnBtn: '決まった HTML', waitBtns: '決まった HTML', hostBtns: '決まった HTML（開発用のホスト切断・時計を進めるボタン）',
  "rows.join('')": '待機室の行（esc 済み）', rows: '結果の行（esc / num 済み）',
  'devBarHtml()': 'esc 済み',
  // ---- 待機室の QR：数値の座標だけで作った SVG（リンクの文字列は入れない） ----
  qr: 'qrBlockHtml() の結果。作れなければ空',
  svg: 'qr-view.js の qrSvg() が数値の座標だけで組み立てた SVG',
  cls: '決まったクラス名をつないだもの', bubble: '公開カード（safeCards 済み）',
  seats: '席（esc / num 済み）', fieldInner: '場（esc / num / safeCards 済み）',
  fouls: '見逃された反則（esc / 作り直した TeX / texInline 済み）',
  "missed.map(f => `…`).join('')": '同上',
  'tex(t)': 'カードIDから作り直した TeX（explainTexOf）',
  "explainTexOf(f.cardIds).map(t => `…`).join('')": 'カードIDから作り直した TeX',
  'texInline(f.detail)': '値の形の TeX だけ通し、ほかは esc（texInlineSafe）',
  'texInline(ev.detail)': '同上',
  lines: '判定の式（カードIDから作り直した TeX）',
  result: '判定の結果の文（esc 済み）',
  // ---- カード交換の画面：カードは safeCards を通した ID（自分の exchange.got / gave）だけ。名前は esc、枚数は num ----
  "cs.map(c => cardHtml(c, { showValue })).join('')": 'safeCards を通したカード（交換でもらった／渡したカード）',
  'rowOf(got)': 'safeCards(ex.got) のカードの列', 'rowOf(gave)': 'safeCards(ex.gave) のカードの列',
  list: '交換の組の一覧（名前は esc、枚数は num、ほかは決まった HTML）',
  msg: '交換の文（名前は esc、枚数は num）とカードの列（safeCards 済み）',
  // ---- ルール説明：このアプリが書いた決まった TeX ----
  "tex('0^\\\\circ')": '決まった TeX', "tex('180^\\\\circ')": '決まった TeX', "tex('\\\\sin, \\\\cos, \\\\tan')": '決まった TeX',
  "tex('\\\\tan 90^\\\\circ')": '決まった TeX', "tex('\\\\tan 120^\\\\circ = -\\\\sqrt{3}')": '決まった TeX',
  "tex('\\\\tan 60^\\\\circ = \\\\sqrt{3}')": '決まった TeX', "tex('\\\\sin 30^\\\\circ = \\\\cos 60^\\\\circ = \\\\frac{1}{2}')": '決まった TeX',
  // ---- innerHTML 以外（className・style・セレクタ・トーストの文） ----
  kind: 'toast の className（net.js が決める "error" か空）',
  cw: 'style の数', 'cw * 104 / 72': 'style の数', 'cw * 22 / 72': 'style の数',
  '(avail - n * cw) / (n - 1)': 'style の数', 'Math.floor(fs * avail / w * 10) / 10': 'style の数',
  MAX_PLAY: 'トーストの文（textContent）',
  'Number(t.dataset.i) + 1': 'セレクタの数', 'Number(t.dataset.i) - 1': 'セレクタの数',
  'Math.max(8, Math.min(window.innerWidth - pw - 8, r.left + r.width / 2 - pw / 2))': 'style の数',
  'Math.max(8, r.top - ph - 26)': 'style の数',
};

test('ui.js：テンプレート文字列の ${…} はすべて esc / num を通すか、点検済み', () => {
  const exprs = templateExprs(uiSrc);
  assert.ok(exprs.length > 100, `取り出せた式が少なすぎる（${exprs.length}）`);
  const unreviewed = [];
  const used = new Set();
  for (const { expr, line } of exprs) {
    const e = normalizeExpr(expr);
    if (isSingleCall(e, ['esc', 'num'])) continue;
    if (isLiteralTernary(e)) continue;
    if (Object.hasOwn(REVIEWED, e)) { used.add(e); continue; }
    unreviewed.push(`ui.js:${line}  \${${e}}`);
  }
  assert.deepEqual(unreviewed, [], `点検していない式があります。esc()/num() を通すか、点検して REVIEWED に足してください:\n${unreviewed.join('\n')}`);
  const stale = Object.keys(REVIEWED).filter(k => !used.has(k));
  assert.deepEqual(stale, [], 'もう使われていない点検項目');
});

test('ui.js：ネットから来る値の主な箇所は esc / num / safeCards を通している', () => {
  const exprs = new Set(templateExprs(uiSrc).map(x => normalizeExpr(x.expr)));
  for (const e of [
    'num(pub.field.count)', 'num(r.place)', 'esc(m.id)', 'esc(id)', 'num(arr(lp.cardIds).length)', 'num(handCounts[id])',
    'num(rv.length)', 'esc(r.title)', 'esc(r.name)', 'esc(f.name)', 'esc(f.reasonText)', 'esc(ev.byName)', 'esc(ev.challengerName)',
    'esc(ev.reasonText)', 'esc(r.code)', 'esc(c.id)', 'esc(nameOf(id))', 'esc(nameOf(pub.field.by))', 'esc(nameOf(lp.by))',
  ]) assert.ok(exprs.has(e), `${e} がない`);
  // ネットから来た TeX をそのまま tex() に渡していない
  assert.ok(!/tex\(\s*l\.tex\s*\)/.test(uiSrc), 'l.tex を tex() に渡している');
  assert.ok(!/\.lines\b/.test(uiSrc), 'pub の lines を使っている');
});

test('ui.js：0切りは削除済み／場のカードにも値ヒントを出す／出すボタンは枚数が合うときだけ', () => {
  assert.ok(!/zeroCut|0切り/.test(uiSrc), 'ui.js に 0切りが残っている');
  assert.equal((uiSrc.match(/showValue: st\.hint === 'value'/g) || []).length, 3, '手札と場の2か所（出した札・流れた直後の札）にヒント「値」');
  assert.match(uiSrc, /canPlay = myTurn && pub\.phase === 'playing' && n > 0 && \(!pub\.field \|\| n === num\(pub\.field\.count\)\)/);
});

test('ui.js：HTML を入れる場所は innerHTML の3か所だけ。eval などは使わない', () => {
  const sinks = uiSrc.match(/\.innerHTML\s*=/g) || [];
  assert.equal(sinks.length, 3, 'app / overlayRoot / ヒントの図');
  for (const bad of ['insertAdjacentHTML', 'outerHTML', 'document.write', 'eval(', 'new Function', 'setTimeout(\'', 'setTimeout("']) {
    assert.ok(!uiSrc.includes(bad), `${bad} を使っている`);
  }
  // KaTeX は trust: false（\href などを使わせない）
  assert.match(uiSrc, /trust: false/);
});

test('index.html：CSP の meta タグがある', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(m, 'CSP の meta がない');
  const csp = m[1];
  for (const part of [
    "default-src 'none'",
    "script-src 'self' https://www.gstatic.com",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data:",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebasedatabase.app wss://*.firebasedatabase.app",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ]) assert.ok(csp.includes(part), `「${part}」がない`);
  assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp), 'script に unsafe-inline を付けない');
  assert.ok(!/script-src[^;]*'unsafe-eval'/.test(csp), 'script に unsafe-eval を付けない');
  assert.ok(!/jsdelivr/.test(html), '外部の配信元（jsdelivr）に頼らない（KaTeX は vendor/katex に同梱）');
  // CSP は最初の <script>・<link> より前に置く
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<link'), 'CSP は link より前');
});

test('index.html：読み込むファイルはすべて自分のサイト内（外部の配信元を読まない）', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const refs = [...html.matchAll(/<(?:script|link|img)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  assert.ok(refs.length >= 3, `読み込みの指定が少なすぎる（${refs.length}）`);
  for (const r of refs) assert.ok(!/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(r), `外部の配信元を読んでいる: ${r}`);
});

test('vendor/qrcode：QR 生成ライブラリ（qrcode-generator・MIT）が LICENSE つきで同梱されている', () => {
  assert.ok(existsSync(new URL('../vendor/qrcode/qrcode.mjs', import.meta.url)), 'qrcode.mjs がない');
  const lic = readFileSync(new URL('../vendor/qrcode/LICENSE', import.meta.url), 'utf8');
  assert.match(lic, /MIT/);
  assert.match(lic, /Kazuhiko Arase/);
  const lib = readFileSync(new URL('../vendor/qrcode/qrcode.mjs', import.meta.url), 'utf8');
  assert.match(lib, /export const qrcode\b/, 'ES Module として qrcode を export している');
  // 外部通信・動的な実行をしない
  for (const bad of [/\beval\s*\(/, /new Function\b/, /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /\bimport\s*\(/, /^import\s/m]) {
    assert.ok(!bad.test(lib), `ライブラリに ${bad} がある`);
  }
});

test('ui.js：QR は img / data URL を使わず、リンクの文字列を HTML に入れない', () => {
  assert.ok(!/createImgTag|createDataURL|createSvgTag|createTableTag|<img\b/.test(uiSrc), 'img / data URL を使っている');
  assert.match(uiSrc, /qrSvg\(qrMatrix\(link\)\)/);
  assert.ok(!/\$\{link\}/.test(uiSrc), 'リンクの文字列をテンプレートに入れている');
});
