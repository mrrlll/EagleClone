import type { JobInfo } from "./generated/JobInfo";
import type { JobState } from "./generated/JobState";

export const terminalJob = (state: JobState) =>
  state === "completed" || state === "cancelled" || state === "failed";

export function createJobRefresh() {
  let lastRefresh = -Infinity;
  let latest = new Map<string, JobInfo>();
  let dirty = false;
  return (jobs: JobInfo[], now: number, liveThumbnails = false) => {
    let completed = false;
    let libraryChanged = false;
    for (const job of jobs) {
      const previous = latest.get(job.id);
      if (job.kind === "duplicates") continue;
      if (terminalJob(job.state) && previous?.state !== job.state) {
        completed = true;
        libraryChanged ||= job.kind !== "refresh";
      } else if (
        (job.state === "indexing" ||
          (job.state === "rendering" && !liveThumbnails)) &&
        (job.done !== previous?.done || job.state !== previous?.state)
      )
        dirty = true;
    }
    latest = new Map(jobs.map((job) => [job.id, job]));
    const refresh = completed || (dirty && now - lastRefresh >= 3000);
    if (refresh) {
      lastRefresh = now;
      dirty = false;
    }
    return { refresh, completed, libraryChanged };
  };
}
