// 三角比大富豪 — QR コード（js/qr-view.js）のテスト
// 行列を画像にして「デコードして元のリンクに戻る」確認は、デコード用ライブラリ（jsQR）が必要。
// jsQR はプロジェクトに入れない。使うときだけ、別の場所に npm pack で取り出して、環境変数で場所を教える：
//   JSQR_PATH=<取り出したフォルダ>/package/dist/jsQR.js  npm test
// 指定が無いときは、そのテストだけ省く（skip）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { qrMatrix, qrSvg, QR_DARK, QR_LIGHT, QR_QUIET } from '../js/qr-view.js';
import { buildJoinLink } from '../js/join-link.js';

const LINKS = [
  'http://localhost:8765/?room=4827',
  'https://hogepiyo57.github.io/trig-daifugo/?room=4827',
  'https://example.com/a/b%20c/index.html?room=1000',
];

test('qrMatrix：リンクから正方形のモジュール行列ができる', () => {
  for (const link of LINKS) {
    const m = qrMatrix(link);
    assert.ok(m.length >= 21, '最小の QR（21×21）以上');
    assert.equal((m.length - 17) % 4, 0, 'QR の大きさは 17 + 4×バージョン');
    for (const row of m) {
      assert.equal(row.length, m.length, '正方形');
      for (const v of row) assert.equal(typeof v, 'boolean');
    }
    // 3つの位置検出パターンの角（左上・右上・左下）は濃い。右下は位置検出パターンではない
    const n = m.length;
    assert.ok(m[0][0] && m[0][n - 1] && m[n - 1][0], '位置検出パターンの角が濃い');
    assert.ok(m.flat().some(Boolean) && m.flat().some(v => !v));
  }
});

test('qrMatrix：同じ入力なら同じ結果（決まった形）', () => {
  const link = LINKS[1];
  assert.deepEqual(qrMatrix(link), qrMatrix(link));
  assert.notDeepEqual(qrMatrix('http://localhost:8765/?room=4827'), qrMatrix('http://localhost:8765/?room=4828'));
});

test('qrMatrix：QR にできない文字列は例外（ASCII の印字文字だけ・空や長すぎるものは不可）', () => {
  for (const bad of ['', '日本語', 'http://x/?q=é', 'a\nb', 'a'.repeat(201), null, undefined, 123]) {
    assert.throws(() => qrMatrix(bad), String(bad));
  }
});

/** qrSvg が出した path の d（M x y h w v1 h-w z の連なり）を、余白つきの行列に戻す */
function parseSvg(svg) {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  const size = Number(vb[1]);
  const grid = Array.from({ length: size }, () => Array(size).fill(false));
  const d = /<path fill="[^"]+" d="([^"]*)"/.exec(svg)[1];
  for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
    assert.equal(m[3], m[4]);
    for (let i = 0; i < Number(m[3]); i++) grid[Number(m[2])][Number(m[1]) + i] = true;
  }
  return { size, grid };
}

test('qrSvg：余白4モジュール以上・白背景・濃紺。座標の数値と決まった文字列だけでできている', () => {
  assert.ok(QR_QUIET >= 4);
  assert.equal(QR_DARK, '#2B2A4C');
  assert.equal(QR_LIGHT, '#FFFFFF');
  for (const link of LINKS) {
    const m = qrMatrix(link);
    const svg = qrSvg(m);
    const n = m.length;
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '));
    assert.ok(svg.includes(`viewBox="0 0 ${n + 8} ${n + 8}"`));
    assert.ok(svg.includes(`<rect width="${n + 8}" height="${n + 8}" fill="#FFFFFF"/>`));
    assert.ok(svg.includes('fill="#2B2A4C"'));
    // 値の入る場所は数字だけ。リンクの文字列（http・room など）は入っていない
    const shape = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" shape-rendering="crispEdges" role="img" aria-label="参加用のQRコード"><rect width="\d+" height="\d+" fill="#FFFFFF"\/><path fill="#2B2A4C" d="(?:M\d+ \d+h\d+v1h-\d+z)+"\/><\/svg>$/;
    assert.match(svg, shape);
    assert.ok(!svg.includes('room') && !svg.includes('localhost') && !svg.includes('github'));
    // 行列に戻すと元と一致し、周囲の4モジュールは白のまま
    const { size, grid } = parseSvg(svg);
    assert.equal(size, n + 8);
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
      const inside = r >= 4 && r < 4 + n && c >= 4 && c < 4 + n;
      assert.equal(grid[r][c], inside ? m[r - 4][c - 4] : false, `(${r},${c})`);
    }
  }
});

test('qrSvg：参加リンクの QR は一辺 37 モジュール以下に収まる（サブパスつき GitHub Pages のリンク）', () => {
  const link = buildJoinLink('https://hogepiyo57.github.io/trig-daifugo/', '4827');
  const n = qrMatrix(link).length;
  assert.ok(n <= 37, `モジュール数が多すぎる（${n}）。読み取りにくくなる`);
});

const jsqrPath = process.env.JSQR_PATH;
test('QR をデコードすると元のリンクに戻る（jsQR を JSQR_PATH で渡したときだけ）', { skip: jsqrPath ? false : 'JSQR_PATH が未指定（デコード用ライブラリを使わない）' }, async () => {
  const jsQR = (await import(pathToFileURL(jsqrPath).href)).default;
  const scale = 6;
  for (const link of LINKS) {
    const { size, grid } = parseSvg(qrSvg(qrMatrix(link))); // SVG に書いた内容そのものから画像を作る
    const w = size * scale;
    const data = new Uint8ClampedArray(w * w * 4);
    const dark = [0x2B, 0x2A, 0x4C];
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const on = grid[Math.floor(y / scale)][Math.floor(x / scale)];
      const o = (y * w + x) * 4;
      const col = on ? dark : [255, 255, 255];
      data[o] = col[0]; data[o + 1] = col[1]; data[o + 2] = col[2]; data[o + 3] = 255;
    }
    const res = jsQR(data, w, w);
    assert.ok(res, `デコードできない: ${link}`);
    assert.equal(res.data, link);
  }
});
