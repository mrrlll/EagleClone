import { expect, it } from "vitest";
import { bars } from "./Waveform";

it("groups the peaks into bars by their loudest value", () => {
  expect(bars([0, 51, 255, 102], 2)).toEqual([0.2, 1]);
  expect(bars([255, 0], 4)).toEqual([1, 1, 0, 0]);
  expect(bars([], 4)).toEqual([]);
  expect(bars([10], 0)).toEqual([]);
});
