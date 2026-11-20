import { expect, it } from "vitest";
import { createJobRefresh } from "./jobRefresh";
import type { JobInfo } from "./generated/JobInfo";

const job: JobInfo = {
  id: "register",
  kind: "register",
  created_ms: 0,
  state: "indexing",
  done: 0,
  total: 200_000,
  failures: [],
  failure_count: 0,
};

it("reduces invalidations for a simulated 100k-file job sampled every 750 ms", () => {
  const refresh = createJobRefresh();
  let rereads = 0;
  for (let sample = 0; sample < 400; sample++) {
    const progress: JobInfo = {
      ...job,
      state: sample < 200 ? "indexing" : "rendering",
      done: sample * 500,
    };
    if (refresh([progress], sample * 750).refresh) rereads++;
  }
  expect(rereads).toBe(100); // Before throttling: 400.
  expect(
    refresh([{ ...job, state: "completed", done: job.total }], 300_000),
  ).toEqual({
    refresh: true,
    completed: true,
    libraryChanged: true,
  });
  expect(
    refresh([{ ...job, state: "completed", done: job.total }], 300_750).refresh,
  ).toBe(false);
});

it("updates thumbnails without reloading pages during the rendering phase", () => {
  const refresh = createJobRefresh();
  for (let sample = 0; sample < 20; sample++) {
    expect(
      refresh(
        [{ ...job, state: "rendering", done: 100_000 + sample }],
        sample * 750,
        true,
      ).refresh,
    ).toBe(false);
  }
  expect(
    refresh([{ ...job, state: "completed", done: 200_000 }], 15_000, true)
      .refresh,
  ).toBe(true);
});
