// Import the dispatcher with both boot paths stubbed. Neither process starts.
import { afterEach, expect, it, vi } from "vitest"

vi.mock("./port.js", () => ({ openChildPort: () => ({ onFrame: vi.fn() }) }))
vi.mock("./host-main.js", () => ({ runHost: vi.fn() }))
vi.mock("./exthost-bridge/child.js", () => ({ runExtHostChild: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.each([false, true])("counts diagnostic callbacks in ten idle minutes, enabled=%s", async enabled => {
  vi.useFakeTimers()
  vi.stubEnv("KAMIN_HOST_LOOP_MONITOR", enabled ? "1" : undefined)
  const interval = globalThis.setInterval
  const tick = vi.fn()
  vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number) =>
    interval(() => { tick(); fn() }, ms)) as typeof setInterval)
  const argv = process.argv
  try {
    for (const args of [[], ["--role=exthost"]]) {
      vi.resetModules()
      process.argv = args
      await import("./kamin-host.js")
    }
  } finally { process.argv = argv }
  vi.advanceTimersByTime(600_000)
  expect(tick).toHaveBeenCalledTimes(enabled ? 1200 : 0)
})
