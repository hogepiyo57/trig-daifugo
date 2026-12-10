// テスト用：JS のソースから、テンプレート文字列の中の ${…} の式をすべて取り出す（入れ子も含む）
// 簡易な字句解析。文字列・コメント・正規表現リテラル（よくある形）を読み飛ばす。

/** src の中のテンプレート文字列の ${…} を、出てきた順に返す。{ expr, line } */
export function templateExprs(src) {
  const out = [];
  scanCode(src, 0, src.length, out, src);
  return out;
}

const lineOf = (src, i) => src.slice(0, i).split('\n').length;

// code 部分を読む。テンプレート文字列を見つけたら中を読む
function scanCode(src, i, end, out, all, stopAtBrace = false) {
  let depth = 0;
  let prevSig = '';   // 直前の意味のある文字（正規表現か割り算かの見分け用）
  while (i < end) {
    const ch = src[i];
    const nx = src[i + 1];
    if (ch === '/' && nx === '/') { i = src.indexOf('\n', i); if (i < 0) return end; continue; }
    if (ch === '/' && nx === '*') { i = src.indexOf('*/', i + 2) + 2; continue; }
    if (ch === '"' || ch === "'") { i = skipString(src, i); prevSig = 'a'; continue; }
    if (ch === '`') { i = scanTemplate(src, i + 1, out, all); prevSig = 'a'; continue; }
    if (ch === '/' && (prevSig === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prevSig))) { i = skipRegex(src, i); prevSig = 'a'; continue; }
    if (stopAtBrace) {
      if (ch === '{') depth++;
      else if (ch === '}') { if (depth === 0) return i; depth--; }
    }
    if (!/\s/.test(ch)) prevSig = /[\w$)\]]/.test(ch) ? 'a' : ch;
    i++;
  }
  return i;
}

function skipString(src, i) {
  const q = src[i++];
  while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
  return i + 1;
}

function skipRegex(src, i) {
  i++;
  let cls = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '[') cls = true;
    else if (ch === ']') cls = false;
    else if (ch === '/' && !cls) { i++; break; }
    else if (ch === '\n') break;
    i++;
  }
  while (/[a-z]/i.test(src[i] || '')) i++;
  return i;
}

// テンプレート文字列の中（` の次から）を読み、閉じ ` の次の位置を返す
function scanTemplate(src, i, out, all) {
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') return i + 1;
    if (ch === '$' && src[i + 1] === '{') {
      const start = i + 2;
      const close = scanCode(src, start, src.length, out, all, true);
      out.push({ expr: src.slice(start, close), line: lineOf(all, start) });
      i = close + 1;
      continue;
    }
    i++;
  }
  return i;
}

/** 式を比べやすい形にする：空白をまとめ、入れ子のテンプレート文字列の中身を `…` に置きかえる */
export function normalizeExpr(expr) {
  let s = '';
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === '`') {
      const sub = [];
      const j = scanTemplate(expr, i + 1, sub, expr);
      s += '`…`';
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'") { const j = skipString(expr, i); s += expr.slice(i, j); i = j; continue; }
    s += ch;
    i++;
  }
  return s.replace(/\s+/g, ' ').trim();
}
