interface RenderProbe {
  renders?: Record<string, number>;
  firstRenderMs?: Record<string, number>;
}

// The native host installs this probe only for an explicit measurement run.
export function recordRender(name: string) {
  const probe = (window as Window & { __eaglePerf?: RenderProbe }).__eaglePerf;
  if (!probe) return;
  const counts = (probe.renders ??= {});
  counts[name] = (counts[name] ?? 0) + 1;
  const first = (probe.firstRenderMs ??= {});
  first[name] ??= performance.now();
}
