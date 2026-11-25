import { describe, expect, it } from "vitest";
import { resolveSourceSelection } from "./sourceSelection";

describe("selected folder follows its registered root", () => {
  const before = { path: "C:\\元", identity: "same-folder" };
  const after = { path: "C:\\移動先\\改名", identity: "same-folder" };
  it("rebases the root and a selected descendant by identity", () => {
    expect(resolveSourceSelection(before.path, before, [after])).toEqual({
      path: after.path,
      anchor: after,
    });
    expect(
      resolveSourceSelection("C:\\元\\子\\日本語📷", before, [after]).path,
    ).toBe("C:\\移動先\\改名\\子\\日本語📷");
  });
  it("does not follow a reused path or a matching string prefix", () => {
    const replacement = { path: before.path, identity: "different-folder" };
    expect(
      resolveSourceSelection(before.path, before, [replacement]).anchor,
    ).toEqual(replacement);
    expect(
      resolveSourceSelection("C:\\元ではない\\子", before, [after]).path,
    ).toBe("C:\\元ではない\\子");
    expect(resolveSourceSelection(null, before, [after])).toEqual({
      path: null,
      anchor: null,
    });
  });
  it("uses the closest root and handles a drive root separator", () => {
    const nested = { path: "C:\\元\\子", identity: "nested" };
    expect(
      resolveSourceSelection("C:\\元\\子\\孫", null, [before, nested]).anchor,
    ).toEqual(nested);
    expect(
      resolveSourceSelection("C:\\写真", { path: "C:\\", identity: "drive" }, [
        { path: "C:\\新ルート", identity: "drive" },
      ]).path,
    ).toBe("C:\\新ルート\\写真");
  });
});
