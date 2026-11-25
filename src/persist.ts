import { invoke } from "./ipc";

type Decode<T> = (value: unknown) => T;

function decodeJson<T>(raw: string | null, decode: Decode<T>, fallback: T): T {
  try {
    return decode(JSON.parse(raw ?? "null"));
  } catch {
    return fallback;
  }
}

export function readLocal<T>(key: string, decode: Decode<T>, fallback: T): T {
  try {
    return decodeJson(localStorage.getItem(key), decode, fallback);
  } catch {
    return fallback;
  }
}

export function writeLocal(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function uiState<T>(
  key: string,
  { decode, fallback }: { decode: Decode<T>; fallback: T },
) {
  async function load() {
    const raw = await invoke("ui_state", { key });
    return { raw, value: decodeJson(raw, decode, fallback) };
  }

  // Each caller controls the lifetime of its write queue.
  function writer() {
    let pending = Promise.resolve();
    const enqueue = (
      task: () => Promise<void>,
      onError: (error: unknown) => void = () => {},
    ) => {
      pending = pending.then(task).catch(onError);
      return pending;
    };
    const save = (value: string) => invoke("save_ui_state", { key, value });
    const writeRaw = (value: string) => enqueue(() => save(value));
    return {
      writeRaw,
      write: (value: T) => writeRaw(JSON.stringify(value)),
      update: (change: (previous: T) => T, onError: (error: unknown) => void) =>
        enqueue(async () => {
          const { value } = await load();
          await save(JSON.stringify(change(value)));
        }, onError),
    };
  }

  return { load, writer };
}
