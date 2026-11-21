import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatDuration,
  formatFileSize,
  plainPath,
} from "./format";

describe("library formatting", () => {
  it("preserves each size precision across the MB boundary", () => {
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(1_048_576)).toBe("1.00 MB");
    expect(formatFileSize(1_048_576, 1)).toBe("1.0 MB");
  });

  it("pads seconds and preserves the library date format", () => {
    expect(formatDuration(61_999)).toBe("1:01");
    expect(
      formatDateTime(new Date(2026, 10, 20, 15, 5).getTime(), "compact"),
    ).toBe("2026/11/20 15:05");
  });
});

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
