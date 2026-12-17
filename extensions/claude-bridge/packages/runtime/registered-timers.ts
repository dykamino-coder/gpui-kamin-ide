// Keep timer attribution at creation, not on each tick or terminal chunk.
// Native handles are preserved: ref/unref/refresh and callback arguments work.
type Handle = ReturnType<typeof globalThis.setTimeout>;
type Clearable = Parameters<typeof globalThis.clearTimeout>[0];
interface Entry {
  kind: string;
  repeating: boolean;
}
const active = new Map<Handle, Entry>();

export function registeredTimers(kind: string) {
  function setTimeout(
    callback: (...args: any[]) => void,
    ms?: number,
    ...args: any[]
  ): Handle {
    const handle = globalThis.setTimeout(() => {
      active.delete(handle);
      callback(...args);
    }, ms);
    active.set(handle, { kind, repeating: false });
    return handle;
  }
  function setInterval(
    callback: (...args: any[]) => void,
    ms?: number,
    ...args: any[]
  ): Handle {
    const handle = globalThis.setInterval(callback, ms, ...args);
    active.set(handle, { kind, repeating: true });
    return handle;
  }
  function clearTimeout(handle: Clearable): void {
    active.delete(handle as Handle);
    globalThis.clearTimeout(handle);
  }
  function clearInterval(handle: Clearable): void {
    active.delete(handle as Handle);
    globalThis.clearInterval(handle);
  }
  return { setTimeout, setInterval, clearTimeout, clearInterval };
}

/** Only health requests allocate these summaries. No per-tick work. */
export function registeredTimerCounts() {
  const byKind: Record<string, { deadlines: number; intervals: number }> = {};
  for (const { kind, repeating } of active.values()) {
    const counts = (byKind[kind] ??= { deadlines: 0, intervals: 0 });
    if (repeating) counts.intervals++;
    else counts.deadlines++;
  }
  return { total: active.size, byKind };
}
