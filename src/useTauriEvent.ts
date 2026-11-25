import { useEffect, useEffectEvent } from "react";
import type { EventCallback } from "@tauri-apps/api/event";
import { subscribeTauriEvent, type TauriEventName } from "./events";

export function useTauriEvent<T>(
  name: TauriEventName,
  handler: EventCallback<T>,
  {
    onError,
    scope,
  }: { onError?: (error: unknown) => void; scope?: unknown } = {},
) {
  const onEvent = useEffectEvent(handler);
  const onFailure = useEffectEvent((error: unknown) => onError?.(error));

  useEffect(() => {
    const { ready, stop } = subscribeTauriEvent(name, onEvent);
    void ready.catch(onFailure);
    return stop;
  }, [name, scope]);
}
