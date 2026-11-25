import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { beforeEach, expect, it, vi } from "vitest";
import { subscribeTauriEvent, tauriEvents } from "./events";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

beforeEach(() => {
  vi.mocked(listen).mockReset();
});

it("releases a listener even if it finishes registering after teardown", async () => {
  let finish!: (dispose: UnlistenFn) => void;
  vi.mocked(listen).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const subscription = subscribeTauriEvent(tauriEvents.assetsChanged, vi.fn());
  subscription.stop();
  const dispose = vi.fn();
  finish(dispose);
  await subscription.ready;
  expect(dispose).toHaveBeenCalledTimes(1);
});

it("forwards events until the registered listener stops", async () => {
  const dispose = vi.fn();
  vi.mocked(listen).mockResolvedValueOnce(dispose);
  const handle = vi.fn();
  const subscription = subscribeTauriEvent(tauriEvents.jobsChanged, handle);
  await subscription.ready;
  const deliver = vi.mocked(listen).mock.calls[0][1];
  const event = { event: tauriEvents.jobsChanged, id: 1, payload: null };
  deliver(event);
  expect(handle).toHaveBeenCalledWith(event);
  subscription.stop();
  deliver(event);
  expect(handle).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
});
