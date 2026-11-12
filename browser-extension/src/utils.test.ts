import { it, expect } from "vitest";
import { filename, imageUrl, webUrl, urlHash } from "./utils";
it("新しい保存名をWindowsの禁止文字・予約名・長い絵文字から保護する", () => {
  expect(filename("https://example.test/CON.png")).toBe("_CON.png");
  expect(filename("https://example.test/a%2Fb%3F.jpg")).toBe("a_b_.jpg");
  const name = filename("😀".repeat(150));
  expect(name.length + 37).toBeLessThan(255);
  expect(name.endsWith(".png")).toBe(true);
  expect(name).not.toContain("\uFFFD");
});
it("MIMEを反映して拡張子を選ぶ", () => {
  expect(filename("image.png", "image/webp")).toBe("image.webp");
  expect(filename("https://example.test/asset", "image/svg+xml")).toBe(
    "asset.svg",
  );
  expect(filename("photo.jpeg", "image/jpeg")).toBe("photo.jpg");
});
it("参照元はWeb URLだけを保持し、ローカルファイルのコピーを拒否する", () => {
  expect(webUrl("https://user:password@example.test/photo")).toBe(
    "https://example.test/photo",
  );
  expect(webUrl("file:///C:/private.png")).toBeNull();
  expect(() => imageUrl("file:///C:/private.png")).toThrow();
  expect(() => imageUrl("javascript:alert(1)")).toThrow();
  expect(() => imageUrl("data:text/html,x")).toThrow();
  expect(imageUrl("data:image/png;base64,eA==")).toContain("data:image/png");
});
it("ダウンロードの照合キーにデータURL本体を保存しない", async () => {
  const value = await urlHash("data:image/png;base64,eA==");
  expect(value).toMatch(/^[a-f0-9]{64}$/);
  expect(await urlHash("data:image/png;base64,eA==")).toBe(value);
  expect(await urlHash("data:image/png;base64,eQ==")).not.toBe(value);
});
