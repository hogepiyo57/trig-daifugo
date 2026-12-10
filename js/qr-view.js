// 三角比大富豪 — QR コードの生成と SVG の組み立て（DOM を使わない）
// 生成は vendor/qrcode/qrcode.mjs（qrcode-generator 2.0.4・MIT）。
// SVG は「モジュールの座標（数値）」だけで組み立てる。リンクの文字列は SVG にも HTML にも入れない。
import { qrcode } from '../vendor/qrcode/qrcode.mjs';

export const QR_DARK = '#2B2A4C';   // QR の色（濃紺）
export const QR_LIGHT = '#FFFFFF';  // 背景（白）
export const QR_QUIET = 4;          // 周囲の余白（クワイエットゾーン）のモジュール数

/**
 * 文字列から QR のモジュール行列（true = 濃いマス）を作る。誤り訂正は M。
 * ASCII の印字文字だけ受けつける（参加リンクは ASCII のみ）。作れないときは例外。
 * @param {string} text
 * @returns {boolean[][]}
 */
export function qrMatrix(text) {
  if (typeof text !== 'string' || !/^[\x20-\x7e]{1,200}$/.test(text)) throw new Error('QR にできない文字列です');
  const qr = qrcode(0, 'M'); // 0 = 大きさは自動
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/**
 * モジュール行列 → インラインの SVG 文字列。使う値は座標（数値）と決まった文字列だけ。
 * 余白（QR_QUIET）と白い背景を含む。
 * @param {boolean[][]} matrix
 */
export function qrSvg(matrix) {
  const n = matrix.length;
  const size = n + QR_QUIET * 2;
  const d = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!matrix[r][c]) { c++; continue; }
      let w = 0;
      while (c + w < n && matrix[r][c + w]) w++;
      d.push(`M${c + QR_QUIET} ${r + QR_QUIET}h${w}v1h-${w}z`);
      c += w;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="参加用のQRコード">`
    + `<rect width="${size}" height="${size}" fill="${QR_LIGHT}"/><path fill="${QR_DARK}" d="${d.join('')}"/></svg>`;
}
