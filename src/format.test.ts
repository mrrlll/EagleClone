import { describe, expect, it } from "vitest";
import {
  formatClock,
  formatDateTime,
  formatDuration,
  formatFileSize,
  formatSpokenDuration,
} from "./format";

describe("library formatting", () => {
  it("preserves each size precision across the MB boundary", () => {
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(1_048_576)).toBe("1.00 MB");
    expect(formatFileSize(1_048_576, 1)).toBe("1.0 MB");
  });

  it("pads seconds and preserves the library date format", () => {
    expect(formatDuration(61_999)).toBe("1:01");
    expect(formatDuration(3_725_000)).toBe("62:05");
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
});

describe("audio time formatting", () => {
  it("shows and reads times", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(268.3)).toBe("4:28");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(NaN)).toBe("0:00");
    expect(formatSpokenDuration(268.3)).toBe("4 分 28 秒");
    expect(formatSpokenDuration(9)).toBe("9 秒");
    expect(formatSpokenDuration(3725)).toBe("1 時間 2 分 5 秒");
  });
});
