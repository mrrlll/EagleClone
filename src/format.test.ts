import { describe, expect, it } from "vitest";
import { formatFileSize, plainPath } from "./format";

describe("ファイルの表記", () => {
  it("小さいファイルをバイトで表示し、1000 KB から MB に切り替える", () => {
    expect(formatFileSize(30)).toBe("30 バイト");
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(999 * 1024)).toBe("999.0 KB");
    expect(formatFileSize(1000 * 1024)).toBe("0.98 MB");
  });

  it("表示とコピーでは Windows の長いパス用接頭辞を除く", () => {
    expect(plainPath("\\\\?\\C:\\files\\image.svg")).toBe(
      "C:\\files\\image.svg",
    );
    expect(plainPath("\\\\?\\UNC\\host\\share\\image.svg")).toBe(
      "\\\\host\\share\\image.svg",
    );
  });
});
