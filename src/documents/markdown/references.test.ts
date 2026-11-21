import { expect, it } from "vitest";
import { documentImageRefs } from "./references";

it("gathers embedded local images without repeats, normal links, or code samples", () => {
  expect(
    documentImageRefs(
      [
        "![image](folder/art.png)",
        "![again](folder/art.png)",
        "![web](https://example.com/remote.png)",
        "[note](other.md) [[name]]",
        "![[photo.jpg|300]]",
        "",
        "\x60\x60\x60",
        "![code](code.png) ![[ignored.jpg]]",
        "\x60\x60\x60",
      ].join("\n"),
    ),
  ).toEqual([
    { kind: "path", target: "folder/art.png" },
    { kind: "name", target: "photo.jpg" },
  ]);
});
