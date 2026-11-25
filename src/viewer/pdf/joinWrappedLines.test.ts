import { describe, expect, it } from "vitest";
import { joinWrappedLines } from "./joinWrappedLines";

describe("joinWrappedLines", () => {
  it("日本語の折り返しは何も挟まずにつなぐ", () => {
    expect(joinWrappedLines("これは長い文章の\n途中で折り返された。")).toBe(
      "これは長い文章の途中で折り返された。",
    );
  });
  it("英語の折り返しは半角スペースでつなぐ", () => {
    expect(joinWrappedLines("The quick brown\nfox jumps")).toBe(
      "The quick brown fox jumps",
    );
  });
  it("行末のハイフンと次の英字は、ハイフンを消してつなぐ", () => {
    expect(joinWrappedLines("an inter-\nnational team")).toBe(
      "an international team",
    );
  });
  it("ハイフンの次が英字でなければハイフンを残してスペースを入れる", () => {
    expect(joinWrappedLines("page 1 -\n2 only")).toBe("page 1 - 2 only");
  });
  it("日本語と英語の境目では、日本語の側にスペースを入れない", () => {
    expect(joinWrappedLines("設定は Windows\nで変える")).toBe(
      "設定は Windowsで変える",
    );
    expect(joinWrappedLines("PDF を\nOpen する")).toBe("PDF をOpen する");
  });
  it("連続した空白を 1 つにし、前後の空白を取る", () => {
    expect(joinWrappedLines("  a   b \n\n  c\t\td  \r\n")).toBe("a b c d");
  });
});
