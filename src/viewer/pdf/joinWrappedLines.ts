// CJK（かな・漢字・ハングル・全角の記号）かどうか。
const wide = /[ᄀ-ᇿ⺀-〿぀-ヿ㄀-ㄯ㄰-㆏ㆠ-ㇿ㈀-䶿一-鿿가-힯豈-﫿︰-﹏＀-￯]/u;

/**
 * 範囲選択した PDF の文字から、行の折り返しで入った改行を取り除いて 1 続きの文にする。
 * - 前後が日本語・中国語などの文字なら何も挟まずにつなぐ
 * - 行末が「-」で次が英字なら、ハイフンを消してつなぐ
 * - それ以外は半角スペース 1 つでつなぐ
 * 空行（段落の区切り）は区切りとして扱わず、同じ規則でつなぐ。
 * 連続した空白は 1 つにまとめ、前後の空白は取る。
 */
export function joinWrappedLines(text: string): string {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  let out = "";
  for (const line of lines) {
    if (!out) {
      out = line;
      continue;
    }
    const last = Array.from(out).at(-1)!;
    const first = Array.from(line)[0];
    if (/[A-Za-z]-$/.test(out) && /^[A-Za-z]/.test(line)) {
      out = out.slice(0, -1) + line;
    } else if (wide.test(last) || wide.test(first)) {
      out += line;
    } else {
      out += ` ${line}`;
    }
  }
  return out;
}
