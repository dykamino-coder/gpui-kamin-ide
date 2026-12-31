import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  layout: [] as Array<() => unknown>,
  passive: [] as Array<() => unknown>,
  active: { value: "a" as string | null },
  bound: { value: null as string | null },
  entries: { value: new Map<string, unknown[]>() },
  debt: new Set<string>(),
}));
vi.mock("preact/hooks", () => ({
  useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (effect: () => unknown) => fixture.layout.push(effect),
  useEffect: (effect: () => unknown) => fixture.passive.push(effect),
}));
vi.mock("../../signals/tabs", () => ({ activeTabId: fixture.active }));
vi.mock("../../signals/session-binding", () => ({ boundTabId: fixture.bound }));
vi.mock("../../signals/jsonl", () => ({
  getJsonlEntries: (tab: string) => fixture.entries.value.get(tab) ?? [],
  tabNeedsRefill: (tab: string) => fixture.debt.has(tab),
  clearRefillDebt: (tab: string) => fixture.debt.delete(tab),
}));
vi.mock("../../signals/replay-progress", () => ({
  setReplayProgress: vi.fn(),
}));
vi.mock("../../signals/open-timeline", () => ({ markOpen: vi.fn() }));
import { completedReplays } from "../../signals/tab-load";
import { useJsonlReplay } from "./useJsonlReplay";

beforeEach(() => {
  fixture.layout.length = fixture.passive.length = 0;
  fixture.active.value = "a";
  fixture.bound.value = null;
  fixture.entries.value.clear();
  fixture.debt.clear();
  completedReplays.clear();
  vi.stubGlobal("window", {});
});
afterEach(() => vi.unstubAllGlobals());

describe("viewer replay subscription and request lifecycle", () => {
  it.each(["first mount", "sender reload", "reconnect"])(
    "binds an empty synchronous replay on %s",
    () => {
      let listener: ((tab: string, status: unknown) => void) | undefined;
      let replaying: string | null = null;
      const unsubscribe = vi.fn();
      const bridge = {
        onJsonlStatus: (callback: typeof listener) => {
          listener = callback;
          return unsubscribe;
        },
        requestJsonlReplay: vi.fn((tab: string) =>
          listener?.(tab, { replayComplete: true }),
        ),
      };
      const done = useJsonlReplay(bridge as any, "a", (next) => {
        replaying = typeof next === "function" ? next(replaying) : next;
      });
      const cleanup = fixture.layout.map((effect) => effect());
      fixture.passive.forEach((effect) => effect());
      expect(bridge.requestJsonlReplay).toHaveBeenCalledExactlyOnceWith("a", "open");
      expect(done.has("a")).toBe(true);
      expect(replaying).toBeNull();
      expect(fixture.bound.value).toBe("a");
      cleanup.forEach((dispose) => (dispose as (() => void) | undefined)?.());
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it("records background completion without rebinding the active conversation", () => {
    let listener: (tab: string, status: unknown) => void = () => {};
    fixture.active.value = "b";
    fixture.bound.value = "b";
    fixture.entries.value.set("a", ["live entry"]);
    fixture.debt.add("a");
    const bridge = {
      onJsonlStatus: (callback: typeof listener) => {
        listener = callback;
        return () => {};
      },
      requestJsonlReplay: vi.fn((tab: string) =>
        listener(tab, { replayComplete: true }),
      ),
    };
    const done = useJsonlReplay(bridge as any, "a", () => {});
    fixture.layout.forEach((effect) => effect());
    fixture.passive.forEach((effect) => effect());
    expect(done.has("a")).toBe(true);
    expect(fixture.debt.has("a")).toBe(false);
    expect(fixture.bound.value).toBe("b");
  });
});
