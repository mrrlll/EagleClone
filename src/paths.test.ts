import { describe, expect, it } from "vitest";
import { extension, fileName, pathKey, plainPath, stemEnd } from "./paths";

describe("file paths", () => {
  it("extracts a name from either separator, including an empty final part", () => {
    expect(fileName("C:\\Artwork/archive.tar.gz")).toBe("archive.tar.gz");
    expect(fileName("C:\\Artwork\\")).toBe("");
    expect(fileName("untitled")).toBe("untitled");
  });

  it("keeps empty suffixes and treats dotfiles differently for name selection", () => {
    expect(extension("a.tar.GZ")).toBe("GZ");
    expect(extension("a.")).toBe("");
    expect(extension("a")).toBeUndefined();
    expect(extension(".gitignore")).toBe("gitignore");
    expect(stemEnd(".gitignore")).toBe(".gitignore".length);
    expect(stemEnd("a.tar.GZ")).toBe("a.tar".length);
    expect(stemEnd("a.")).toBe(1);
  });

  it("displays long drive and network paths without their prefixes", () => {
    expect(plainPath("\\\\?\\C:\\files\\image.svg")).toBe(
      "C:\\files\\image.svg",
    );
    expect(plainPath("\\\\?\\UNC\\host\\share\\image.svg")).toBe(
      "\\\\host\\share\\image.svg",
    );
  });

  it("compares clipboard paths across case, separators and prefix forms", () => {
    expect(pathKey("\\\\?\\unc\\HOST\\Share\\Image.SVG")).toBe(
      pathKey("\\\\host\\share\\image.svg"),
    );
    expect(pathKey("\\\\?\\C:\\Files\\Image.SVG")).toBe(
      pathKey("c:/files/image.svg"),
    );
  });
});
