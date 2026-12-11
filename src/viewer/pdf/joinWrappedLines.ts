// CJK（かな・漢字・ハングル・全角の記号）かどうか。
export const wide = /[ᄀ-ᇿ⺀-〿぀-ヿ㄀-ㄯ㄰-㆏ㆠ-ㇿ㈀-䶿一-鿿가-힯豈-﫿︰-﹏＀-￯]/u;

/** 連続した空白を 1 つにまとめ、前後の空白を取る。 */
export function tidyLine(line: string): string {
  return line.replace(/\s+/g, " ").trim();
}

/**
 * 折り返された 1 行を、それまでの文につなぐ。
 * - 前後が日本語・中国語などの文字なら何も挟まずにつなぐ
 * - 行末が「-」で次が英字なら、ハイフンを消してつなぐ
 * - それ以外は半角スペース 1 つでつなぐ
 */
export function joinLine(out: string, line: string): string {
  if (!out) return line;
  if (!line) return out;
  const last = Array.from(out).at(-1)!;
  const first = Array.from(line)[0];
  if (/[A-Za-z]-$/.test(out) && /^[A-Za-z]/.test(line))
    return out.slice(0, -1) + line;
  if (wide.test(last) || wide.test(first)) return out + line;
  return `${out} ${line}`;
}

/**
 * 範囲選択した文字の改行をすべて取り除いて 1 続きの文にする（つなぎ方は
 * `joinLine`）。空行も区切りとして扱わない。PDF の位置が分からないときに使う。
 */
export function joinWrappedLines(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map(tidyLine)
    .filter(Boolean)
    .reduce(joinLine, "");
}
