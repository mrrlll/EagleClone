import { afterEach, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

afterEach(() => vi.unstubAllGlobals());

it("writes the text as given and forwards the clipboard result to the caller", async () => {
  const error = new Error("clipboard unavailable");
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(error);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  const text = " 日本語\n二行目\t";
  await expect(copyText(text)).resolves.toBeUndefined();
  expect(writeText).toHaveBeenCalledWith(text);
  await expect(copyText("retry")).rejects.toBe(error);
});
