import { describe, expect, it } from "vitest";
import { formatDateTime, formatDuration, formatFileSize } from "./format";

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
