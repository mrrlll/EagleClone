import { NativeError } from "../ipc";

export type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error";

export function createAutosave({
  save,
  delay,
  onState,
  onError,
}: {
  save: (force: boolean) => Promise<void>;
  delay: () => number;
  onState: (state: SaveState, error: string) => void;
  onError: (detail: string) => void;
}) {
  let dirty = false;
  let blocked = false;
  let mounted = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | null = null;
  const publish = (state: SaveState, error = "") => {
    if (mounted) onState(state, error);
  };

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), delay());
  }

  async function run(force = false, closing = false): Promise<boolean> {
    clearTimeout(timer);
    // Each waiter rechecks the slot because a preceding waiter may have
    // taken it while the first save was in progress.
    while (running) {
      if (!(await running) && !force) return false;
    }
    if (blocked && !force) return false;
    if (!dirty && !force) return true;
    dirty = false;
    publish("saving");
    running = Promise.resolve()
      .then(() => save(force))
      .then(
        () => {
          blocked = false;
          publish(dirty ? "dirty" : "saved");
          return true;
        },
        (error: unknown) => {
          dirty = true;
          blocked = error instanceof NativeError && error.code === "conflict";
          const detail = error instanceof Error ? error.message : String(error);
          publish(blocked ? "conflict" : "error", detail);
          if (!blocked || !mounted) onError(detail);
          return false;
        },
      )
      .finally(() => {
        running = null;
      });
    const ok = await running;
    if (ok && dirty && !blocked) {
      if (closing || !mounted) return run(false, true);
      schedule();
    }
    return ok;
  }

  return {
    isClean: () => !dirty && !running,
    changed() {
      dirty = true;
      if (!blocked) {
        publish("dirty");
        schedule();
      }
    },
    flush: () => run(false, true),
    overwrite: () => run(true),
    reset() {
      clearTimeout(timer);
      dirty = false;
      blocked = false;
      publish("saved");
    },
    mount() {
      mounted = true;
    },
    unmount() {
      mounted = false;
      clearTimeout(timer);
      if (dirty && blocked) {
        onError("編集内容とディスク上の変更が競合しています");
        return Promise.resolve(false);
      }
      return run(false, true);
    },
  };
}
